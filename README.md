# Easy Park Lite

Sistem parkir pintar berbasis IoT untuk area parkir skala kecil–menengah (ruko, kos, klinik, kampus).
Sensor ultrasonik di tiap slot → ESP32 → WiFi → Firebase → dashboard web.

## Fitur

**Pengguna (pengendara)**
- Denah slot real-time (hijau = kosong, merah = terisi, kuning = direservasi)
- Booking slot, ditahan 15 menit lalu otomatis dilepas jika kendaraan tidak datang
- Notifikasi "parkir hampir penuh" (toast + notifikasi browser)
- Prediksi jam sibuk ("Pada hari kerja, parkir biasanya ramai sekitar pukul 12.00–14.00")

**Pengelola**
- Manajemen status slot, status perangkat ESP32 (online/offline), tampilan papan info gerbang
- Grafik okupansi per jam, per hari, per minggu
- Jam tersibuk, jam tersepi, rata-rata durasi parkir, jumlah kendaraan per hari
- Ekspor riwayat & analitik (CSV) serta cetak / simpan laporan sebagai PDF

## Menjalankan

Buka `index.html` langsung di browser, tanpa instalasi. Semua library (Chart.js, Lucide) sudah ada di `assets/vendor/`.

Ada tiga mode. Mode ditampilkan di badge kanan atas:

| Mode | Cara mengaktifkan | Bisa dibuka dari |
|---|---|---|
| **Simulasi** (bawaan) | Tidak perlu apa-apa | Mana saja |
| **ESP32 lokal** | Isi IP alat di halaman **Manajemen → Koneksi Alat** | Laptop yang satu WiFi dengan alat, buka `index.html` dari file (bukan GitHub Pages) |
| **Live (Firebase)** | Isi `FIREBASE_DB_URL` di `js/config.js` | Mana saja, termasuk GitHub Pages dan HP |

**Mode jembatan (untuk demo):** isi `FIREBASE_DB_URL` **dan** hubungkan ESP32 dari satu laptop yang satu WiFi dengan alat. Laptop itu meneruskan data alat ke Firebase, sehingga semua orang yang membuka versi GitHub Pages ikut melihat data real-time, dan booking dari HP tetap menyalakan LED reservasi di alat. Laptop jembatan harus tetap menyala dan membuka dashboard.

Gunakan tombol **Pengguna / Pengelola** di sidebar untuk berpindah tampilan.

## API Alat (ESP32 tim elektro)

Dashboard membaca alat lewat HTTP di WiFi yang sama:

```
GET /api/status
→ { "slots": [ { "id": "A01", "status": "kosong", "distance": 212.4 },
               { "id": "A02", "status": "terisi", "distance": 42.0 } ] }
   status: "kosong" | "terisi" | "error" (error = sensor tidak terbaca)

GET /api/reserve?slot=A01&on=1    nyalakan LED reservasi (on=0 untuk mematikan)
```

Syarat di sisi alat:
- Setiap respons wajib mengirim header `Access-Control-Allow-Origin: *`, supaya browser mau membaca datanya.
- ID slot harus sama dengan `SLOTS` di `js/config.js` (saat ini `A01`, `A02`).

## Struktur Folder

```
index.html, style.css
js/config.js          Pengaturan (jumlah slot, ambang hampir penuh, URL Firebase)
js/analytics.js       Perhitungan okupansi, jam sibuk, durasi, prediksi (rata-rata sederhana)
js/realtime.js        Koneksi real-time ke Firebase (REST streaming, tanpa SDK)
js/esp32.js           Koneksi langsung ke alat ESP32 lewat WiFi lokal
js/app.js             Logika tampilan, booking, manajemen, laporan
firmware/easypark_node/easypark_node.ino   Kode ESP32 alternatif (kirim langsung ke Firebase)
firebase/database.rules.json               Aturan database
tools/sensor_simulator.py                  Pengganti ESP32 untuk uji mode Live
```

## Mode Real-Time (Firebase)

1. Buat project di [Firebase Console](https://console.firebase.google.com), lalu **Build → Realtime Database → Create database** (lokasi Singapore).
2. Di tab **Rules**, tempel isi `firebase/database.rules.json`, lalu **Publish**.
3. Salin URL database (contoh `https://easy-park-lite-default-rtdb.asia-southeast1.firebasedatabase.app`) ke:
   - `js/config.js` → `FIREBASE_DB_URL`
   - firmware → `FIREBASE_URL`
4. Belum punya hardware? Jalankan simulator (Python bawaan, tanpa pip):
   ```
   python tools/sensor_simulator.py <URL_DATABASE> --history 14
   ```
   `--history 14` mengisi riwayat 14 hari supaya grafik langsung terisi.

Struktur data:

```
parking/sensors/A01   { occupied, distance, ts }   ← ESP32
parking/events/<id>   { slot, occupied, ts }        ← ESP32 (riwayat masuk/keluar)
parking/nodes/node-1  { lastSeen, slots, rssi, ip } ← ESP32 (heartbeat tiap 30 detik)
parking/reserved/A01  { expiresAt, code }           ← web (booking)
```

> Rules di atas terbuka untuk keperluan prototype. Sebelum dipakai sungguhan, batasi akses tulis (misalnya dengan Firebase Auth).

## Firmware Alternatif (kirim langsung ke Firebase)

Alat tim elektro saat ini memakai API lokal di atas. Folder `firmware/` berisi alternatif: ESP32 mengirim data langsung ke Firebase, sehingga tidak perlu laptop jembatan. Pakai ini jika ingin alat berjalan sendiri tanpa laptop.

Contoh rancangan: 6 slot = 2 node ESP32, masing-masing menangani 3 slot. Untuk node kedua, ubah `NODE_ID` menjadi `"node-2"` dan ID slot menjadi `B01`–`B03`.

| Slot (node-1) | TRIG | ECHO* | LED Merah | LED Hijau |
|---|---|---|---|---|
| A01 | GPIO 4 | GPIO 34 | GPIO 13 | GPIO 14 |
| A02 | GPIO 16 | GPIO 35 | GPIO 27 | GPIO 26 |
| A03 | GPIO 17 | GPIO 32 | GPIO 25 | GPIO 33 |

OLED SSD1306 (I2C): SDA GPIO 21, SCL GPIO 22. Sensor & OLED diberi daya 5V/3.3V sesuai modul, semua GND disatukan.

\* **ECHO HC-SR04 bertegangan 5V.** Pakai pembagi tegangan (misalnya resistor 1kΩ + 2kΩ) sebelum masuk ESP32. JSN-SR04T (versi tahan air) memakai pin yang sama.

LED RGB common cathode + resistor 220Ω di setiap kaki warna. Kaki biru tidak dipakai, karena kuning dihasilkan dari merah + hijau.

**Upload firmware (Arduino IDE)**
1. Tambahkan board ESP32: *File → Preferences → Additional boards manager URLs* → `https://espressif.github.io/arduino-esp32/package_esp32_index.json`, lalu install **esp32 by Espressif** di Boards Manager.
2. Install library: **ArduinoJson** (v7), **Adafruit SSD1306**, **Adafruit GFX**.
3. Isi `WIFI_SSID`, `WIFI_PASSWORD`, `FIREBASE_URL`, `NODE_ID`, pilih board **ESP32 Dev Module**, lalu upload.
4. Kalibrasi: set `DEBUG_DISTANCE = true`, buka Serial Monitor (115200), lalu sesuaikan `THRESHOLD_CM` dengan tinggi/jarak pemasangan sensor.

Logika deteksi: rata-rata 5 pembacaan, jarak < 100 cm = terisi, status baru dianggap sah setelah stabil 4 detik, dan data hanya dikirim saat status berubah. LED tetap bekerja walaupun WiFi terputus.
