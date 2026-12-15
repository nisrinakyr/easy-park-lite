// ==========================================
// EASY PARK LITE - KONEKSI LANGSUNG KE ESP32 (WIFI LOKAL)
// Membaca alat lewat HTTP di jaringan WiFi yang sama.
//
// API di ESP32 (dibuat tim elektro):
//   GET /api/status
//     -> { "slots": [ { "id": "A01", "status": "kosong" | "terisi" | "error",
//                       "distance": 123.4 }, ... ] }
//   GET /api/reserve?slot=A01&on=1   (on=0 untuk mematikan LED reservasi)
//
// Catatan: browser memblokir permintaan ke http://IP-lokal dari halaman
// https:// (misalnya GitHub Pages). Halaman yang terhubung ke ESP32 harus
// dibuka dari file lokal (index.html) atau http://localhost.
// ==========================================

const ESP32_URL_KEY = "easypark_esp32_url";

const Esp32 = {
  url: "",
  online: false,
  lastSeen: 0,
  readings: {},
  listeners: [],
  timer: null,
  busy: false,

  init() {
    let saved = "";
    try {
      saved = localStorage.getItem(ESP32_URL_KEY) || "";
    } catch (error) {
      console.warn("Alamat ESP32 tidak dapat dibaca:", error);
    }
    this.url = this.normalize(saved || CONFIG.ESP32_URL || "");
  },

  get enabled() {
    return Boolean(this.url);
  },

  // Halaman https tidak boleh meminta data ke http lokal.
  get blocked() {
    return this.enabled &&
      window.location.protocol === "https:" &&
      this.url.startsWith("http:");
  },

  normalize(value) {
    let url = String(value || "").trim();
    if (!url) return "";
    if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
    return url.replace(/\/+$/, "");
  },

  setUrl(value) {
    this.url = this.normalize(value);
    this.online = false;
    this.readings = {};

    try {
      if (this.url) localStorage.setItem(ESP32_URL_KEY, this.url);
      else localStorage.removeItem(ESP32_URL_KEY);
    } catch (error) {
      console.warn("Alamat ESP32 tidak dapat disimpan:", error);
    }

    this.stop();
    this.start();
    this.notify();
  },

  onChange(callback) {
    this.listeners.push(callback);
  },

  notify() {
    this.listeners.forEach(callback => callback());
  },

  async request(path) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CONFIG.ESP32_TIMEOUT_MS);

    try {
      const response = await fetch(`${this.url}${path}`, {
        signal: controller.signal,
        cache: "no-store"
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response;
    } finally {
      clearTimeout(timer);
    }
  },

  async poll() {
    if (this.busy || !this.enabled || this.blocked) return;
    this.busy = true;

    try {
      const response = await this.request("/api/status");
      const payload = await response.json();
      const list = Array.isArray(payload.slots) ? payload.slots : [];

      const readings = {};
      list.forEach(item => {
        if (item && typeof item.id === "string") {
          readings[item.id] = {
            status: item.status,
            distance: typeof item.distance === "number" ? item.distance : null
          };
        }
      });

      this.readings = readings;
      this.online = true;
      this.lastSeen = Date.now();
    } catch (error) {
      this.online = false;
    } finally {
      this.busy = false;
    }

    this.notify();
  },

  start() {
    if (!this.enabled || this.blocked || this.timer) return;
    this.poll();
    this.timer = setInterval(() => this.poll(), CONFIG.ESP32_POLL_MS);
  },

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  },

  // Menyalakan/mematikan LED reservasi di alat.
  reserve(slotId, on) {
    if (!this.enabled || this.blocked || !this.readings[slotId]) return;

    this.request(`/api/reserve?slot=${encodeURIComponent(slotId)}&on=${on ? 1 : 0}`)
      .catch(error => console.warn("Gagal mengirim reservasi ke ESP32:", error));
  },

  // Status sensor untuk satu slot: "terisi" | "kosong" | null (tidak terbaca).
  sensorStatus(slotId) {
    const reading = this.readings[slotId];
    if (!this.online || !reading) return null;
    if (reading.status === "terisi" || reading.status === "kosong") {
      return reading.status;
    }
    return null;
  }
};

Esp32.init();
