/*
 * ==========================================
 * EASY PARK LITE - FIRMWARE NODE ESP32
 * ==========================================
 * 1 node ESP32 membaca 3 sensor ultrasonik (3 slot).
 * 6 slot = 2 node: node-1 (A01-A03) dan node-2 (B01-B03).
 *
 * Alur: sensor -> ESP32 -> WiFi -> Firebase Realtime DB -> dashboard web
 *
 * Logika deteksi (sesuai rancangan):
 *   - Jarak < 100 cm  -> slot terisi, selain itu kosong
 *   - Ambil rata-rata 5 pembacaan
 *   - Status baru dianggap sah setelah stabil 4 detik (anti salah deteksi
 *     karena orang/benda lewat)
 *   - Data hanya dikirim saat status berubah (hemat bandwidth & daya)
 *
 * LED per slot: hijau = kosong, merah = terisi, kuning (merah+hijau) = direservasi
 *
 * Library (Arduino IDE > Library Manager):
 *   - ArduinoJson (Benoit Blanchon) versi 7.x
 *   - Adafruit SSD1306 + Adafruit GFX (jika memakai OLED)
 * Board: "ESP32 Dev Module" (paket esp32 by Espressif)
 */

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <time.h>

// ==========================================
// KONFIGURASI - SESUAIKAN BAGIAN INI
// ==========================================

const char* WIFI_SSID     = "NAMA_WIFI";
const char* WIFI_PASSWORD = "PASSWORD_WIFI";

// URL Firebase Realtime Database, tanpa "/" di akhir.
const char* FIREBASE_URL  = "https://NAMA-PROJECT-default-rtdb.asia-southeast1.firebasedatabase.app";
// Opsional: Database secret (Project settings > Service accounts > Database secrets).
// Kosongkan jika rules database masih mode uji coba.
const char* FIREBASE_AUTH = "";

// Ganti menjadi "node-2" untuk ESP32 kedua (dan ubah ID slot di bawah).
const char* NODE_ID = "node-1";

// Total slot di seluruh area (untuk papan info gerbang).
const int TOTAL_SLOTS = 6;

// Ambang jarak & waktu konfirmasi.
const float THRESHOLD_CM          = 100.0;
const int   SAMPLES               = 5;
const unsigned long CONFIRM_MS    = 4000;
const unsigned long READ_INTERVAL = 300;
const unsigned long POLL_INTERVAL = 5000;   // cek reservasi & total slot
const unsigned long HEARTBEAT_MS  = 30000;  // tanda node masih hidup

// Tampilkan jarak setiap pembacaan di Serial Monitor (untuk kalibrasi).
const bool DEBUG_DISTANCE = false;

// Papan info gerbang (OLED SSD1306 128x64, I2C). Set 0 jika tidak dipakai.
#define USE_OLED 1
#define OLED_SDA 21
#define OLED_SCL 22

// ------------------------------------------
// PIN PER SLOT
// ECHO memakai pin input-only (34, 35) dan 32.
// PENTING: ECHO HC-SR04 bertegangan 5V -> pakai pembagi tegangan
// (mis. 1k + 2k) agar menjadi ~3.3V sebelum masuk ESP32.
// LED RGB common cathode: pin biru tidak dipakai (kuning = merah + hijau).
// ------------------------------------------
struct Slot {
  const char* id;
  uint8_t trigPin;
  uint8_t echoPin;
  uint8_t ledRed;
  uint8_t ledGreen;

  // Status (diisi otomatis)
  bool occupied;
  bool candidate;
  unsigned long candidateSince;
  float distance;
  bool reserved;
  bool needSend;
  bool sendEvent;
};

Slot slots[] = {
  // id     TRIG ECHO  R   G
  { "A01",  4,   34,  13, 14 },
  { "A02",  16,  35,  27, 26 },
  { "A03",  17,  32,  25, 33 },
};

const int SLOT_COUNT = sizeof(slots) / sizeof(slots[0]);

// ==========================================
// OLED
// ==========================================

#if USE_OLED
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
Adafruit_SSD1306 display(128, 64, &Wire, -1);
bool oledReady = false;
#endif

int availableSlots = -1;  // dari server; -1 = belum diketahui

void drawDisplay() {
#if USE_OLED
  if (!oledReady) return;

  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);

  display.setTextSize(1);
  display.setCursor(0, 0);
  display.print("EASY PARK LITE");
  display.setCursor(104, 0);
  display.print(WiFi.status() == WL_CONNECTED ? "ON" : "OFF");

  display.setCursor(0, 18);
  display.print("Slot tersedia:");

  // Jika belum ada data server, tampilkan slot kosong milik node ini.
  int available = availableSlots;
  int total = TOTAL_SLOTS;
  if (available < 0) {
    available = 0;
    for (int i = 0; i < SLOT_COUNT; i++) {
      if (!slots[i].occupied && !slots[i].reserved) available++;
    }
    total = SLOT_COUNT;
  }

  display.setTextSize(3);
  display.setCursor(0, 34);
  display.print(available);
  display.setTextSize(2);
  display.print(" / ");
  display.print(total);

  display.display();
#endif
}

// ==========================================
// SENSOR ULTRASONIK
// ==========================================

float readDistanceOnce(const Slot& slot) {
  digitalWrite(slot.trigPin, LOW);
  delayMicroseconds(2);
  digitalWrite(slot.trigPin, HIGH);
  delayMicroseconds(10);
  digitalWrite(slot.trigPin, LOW);

  // Timeout 30 ms (~5 m). 0 = tidak ada pantulan.
  unsigned long duration = pulseIn(slot.echoPin, HIGH, 30000);
  if (duration == 0) return -1;

  return duration * 0.0343 / 2.0;
}

// Rata-rata beberapa pembacaan; pembacaan gagal diabaikan.
float readDistance(const Slot& slot) {
  float total = 0;
  int valid = 0;

  for (int i = 0; i < SAMPLES; i++) {
    float d = readDistanceOnce(slot);
    if (d > 2 && d < 400) {
      total += d;
      valid++;
    }
    delay(15);  // beri jeda agar gema sebelumnya hilang
  }

  // Tidak ada pantulan sama sekali -> anggap area kosong (jauh).
  return valid > 0 ? total / valid : 999;
}

void setLed(const Slot& slot) {
  bool red = slot.occupied || slot.reserved;
  bool green = !slot.occupied;  // kosong = hijau, reservasi = merah + hijau = kuning
  digitalWrite(slot.ledRed, red ? HIGH : LOW);
  digitalWrite(slot.ledGreen, green ? HIGH : LOW);
}

void updateSlot(Slot& slot) {
  slot.distance = readDistance(slot);
  bool detected = slot.distance < THRESHOLD_CM;

  if (DEBUG_DISTANCE) {
    Serial.printf("[%s] %.1f cm\n", slot.id, slot.distance);
  }

  // Mulai hitung waktu konfirmasi saat bacaan berubah.
  if (detected != slot.candidate) {
    slot.candidate = detected;
    slot.candidateSince = millis();
  }

  // Status baru sah jika stabil selama CONFIRM_MS.
  if (slot.candidate != slot.occupied &&
      millis() - slot.candidateSince >= CONFIRM_MS) {
    slot.occupied = slot.candidate;
    slot.needSend = true;
    slot.sendEvent = true;

    if (slot.occupied) slot.reserved = false;  // pemesan sudah tiba

    Serial.printf("[%s] %s (%.0f cm)\n", slot.id,
                  slot.occupied ? "TERISI" : "KOSONG", slot.distance);
    setLed(slot);
    drawDisplay();
  }
}

// ==========================================
// FIREBASE (REST API)
// ==========================================

String firebaseUrl(const String& path) {
  String url = String(FIREBASE_URL) + "/" + path + ".json";
  if (strlen(FIREBASE_AUTH) > 0) {
    url += "?auth=" + String(FIREBASE_AUTH);
  }
  return url;
}

// Mengembalikan kode HTTP (200 = sukses). Isi respons disimpan ke `response`.
int firebaseRequest(const char* method, const String& path,
                    const String& body, String* response = nullptr) {
  if (WiFi.status() != WL_CONNECTED) return -1;

  String url = firebaseUrl(path);
  HTTPClient http;
  WiFiClientSecure secureClient;
  WiFiClient plainClient;

  if (url.startsWith("https")) {
    // Prototype: sertifikat tidak diverifikasi. Untuk produksi, pasang root CA.
    secureClient.setInsecure();
    http.begin(secureClient, url);
  } else {
    http.begin(plainClient, url);  // untuk uji dengan server lokal
  }

  http.setTimeout(5000);
  http.addHeader("Content-Type", "application/json");

  int code = strcmp(method, "GET") == 0
    ? http.GET()
    : http.sendRequest(method, body);

  if (response && code > 0) *response = http.getString();
  if (code != 200) {
    Serial.printf("Firebase %s %s gagal: %d\n", method, path.c_str(), code);
  }

  http.end();
  return code;
}

void sendSlot(Slot& slot) {
  JsonDocument doc;
  doc["occupied"] = slot.occupied;
  doc["distance"] = (int) slot.distance;
  doc["ts"][".sv"] = "timestamp";  // waktu diisi server Firebase

  String body;
  serializeJson(doc, body);

  if (firebaseRequest("PUT", "parking/sensors/" + String(slot.id), body) != 200) {
    return;  // coba lagi di loop berikutnya
  }

  if (slot.sendEvent) {
    JsonDocument event;
    event["slot"] = slot.id;
    event["occupied"] = slot.occupied;
    event["ts"][".sv"] = "timestamp";

    String eventBody;
    serializeJson(event, eventBody);
    if (firebaseRequest("POST", "parking/events", eventBody) != 200) return;
  }

  slot.needSend = false;
  slot.sendEvent = false;
}

void sendHeartbeat() {
  String slotList;
  for (int i = 0; i < SLOT_COUNT; i++) {
    if (i > 0) slotList += ", ";
    slotList += slots[i].id;
  }

  JsonDocument doc;
  doc["lastSeen"][".sv"] = "timestamp";
  doc["slots"] = slotList;
  doc["rssi"] = WiFi.RSSI();
  doc["ip"] = WiFi.localIP().toString();

  String body;
  serializeJson(doc, body);
  firebaseRequest("PUT", "parking/nodes/" + String(NODE_ID), body);
}

uint64_t nowMillis() {
  time_t now = time(nullptr);
  if (now < 1700000000) return 0;  // jam NTP belum sinkron
  return (uint64_t) now * 1000ULL;
}

// Membaca reservasi (untuk LED kuning) dan menghitung slot tersedia (untuk OLED).
void pollServer() {
  String reservedJson;
  if (firebaseRequest("GET", "parking/reserved", "", &reservedJson) != 200) return;

  JsonDocument reserved;
  deserializeJson(reserved, reservedJson);
  uint64_t now = nowMillis();

  for (int i = 0; i < SLOT_COUNT; i++) {
    JsonVariant item = reserved[slots[i].id];
    bool active = !item.isNull() &&
                  (now == 0 || item["expiresAt"].as<uint64_t>() > now);
    bool newReserved = active && !slots[i].occupied;

    if (newReserved != slots[i].reserved) {
      slots[i].reserved = newReserved;
      setLed(slots[i]);
    }
  }

  String sensorsJson;
  if (firebaseRequest("GET", "parking/sensors", "", &sensorsJson) != 200) return;

  JsonDocument sensors;
  deserializeJson(sensors, sensorsJson);

  int used = 0;
  for (JsonPair pair : sensors.as<JsonObject>()) {
    bool occupied = pair.value()["occupied"] | false;
    JsonVariant r = reserved[pair.key().c_str()];
    bool reservedActive = !r.isNull() &&
                          (now == 0 || r["expiresAt"].as<uint64_t>() > now);
    if (occupied || reservedActive) used++;
  }

  availableSlots = max(0, TOTAL_SLOTS - used);
  drawDisplay();
}

// ==========================================
// WIFI
// ==========================================

void connectWiFi() {
  Serial.printf("Menyambung ke WiFi %s", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 15000) {
    delay(500);
    Serial.print(".");
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("\nTerhubung. IP: %s\n", WiFi.localIP().toString().c_str());
    configTime(7 * 3600, 0, "pool.ntp.org", "time.google.com");  // WIB
  } else {
    Serial.println("\nWiFi gagal. LED tetap berjalan secara lokal.");
  }
}

// ==========================================
// SETUP & LOOP
// ==========================================

unsigned long lastRead = 0;
unsigned long lastPoll = 0;
unsigned long lastHeartbeat = 0;
unsigned long lastWifiRetry = 0;

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println("\n=== Easy Park Lite Node ===");

  for (int i = 0; i < SLOT_COUNT; i++) {
    pinMode(slots[i].trigPin, OUTPUT);
    pinMode(slots[i].echoPin, INPUT);
    pinMode(slots[i].ledRed, OUTPUT);
    pinMode(slots[i].ledGreen, OUTPUT);
  }

#if USE_OLED
  Wire.begin(OLED_SDA, OLED_SCL);
  oledReady = display.begin(SSD1306_SWITCHCAPVCC, 0x3C);
  if (!oledReady) Serial.println("OLED tidak terdeteksi, lanjut tanpa OLED.");
#endif

  // Bacaan awal langsung dipakai sebagai status awal.
  for (int i = 0; i < SLOT_COUNT; i++) {
    slots[i].distance = readDistance(slots[i]);
    slots[i].occupied = slots[i].distance < THRESHOLD_CM;
    slots[i].candidate = slots[i].occupied;
    slots[i].reserved = false;
    slots[i].needSend = true;    // kirim status awal ke server
    slots[i].sendEvent = slots[i].occupied;
    setLed(slots[i]);
    Serial.printf("[%s] awal: %s (%.0f cm)\n", slots[i].id,
                  slots[i].occupied ? "TERISI" : "KOSONG", slots[i].distance);
  }

  drawDisplay();
  connectWiFi();
  drawDisplay();
}

void loop() {
  unsigned long now = millis();

  if (now - lastRead >= READ_INTERVAL) {
    lastRead = now;
    for (int i = 0; i < SLOT_COUNT; i++) updateSlot(slots[i]);
  }

  // Sambung ulang WiFi jika terputus.
  if (WiFi.status() != WL_CONNECTED) {
    if (now - lastWifiRetry > 10000) {
      lastWifiRetry = now;
      Serial.println("WiFi terputus, mencoba lagi...");
      WiFi.reconnect();
      drawDisplay();
    }
    return;
  }

  // Kirim perubahan status (atau ulangi yang sebelumnya gagal).
  for (int i = 0; i < SLOT_COUNT; i++) {
    if (slots[i].needSend) sendSlot(slots[i]);
  }

  if (now - lastHeartbeat >= HEARTBEAT_MS || lastHeartbeat == 0) {
    lastHeartbeat = now;
    sendHeartbeat();
  }

  if (now - lastPoll >= POLL_INTERVAL) {
    lastPoll = now;
    pollServer();
  }
}
