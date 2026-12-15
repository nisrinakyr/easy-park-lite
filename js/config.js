// ==========================================
// EASY PARK LITE - KONFIGURASI
// Ubah nilai di file ini saja, tidak perlu menyentuh file lain.
// ==========================================

const CONFIG = {
  // Daftar slot. Huruf depan menentukan baris di denah (A = atas, B = bawah).
  // Harus sama persis dengan ID slot yang dikirim alat.
  // Alat saat ini: 2 sensor -> A01 dan A02.
  SLOTS: ["A01", "A02"],

  // Lama reservasi sebelum otomatis dilepas.
  BOOKING_MINUTES: 15,

  // Notifikasi "parkir hampir penuh" muncul jika okupansi >= nilai ini (%).
  ALMOST_FULL_PERCENT: 80,

  // Jam operasional parkir (dipakai untuk analitik okupansi harian).
  OPEN_HOUR: 6,
  CLOSE_HOUR: 22,

  // Simulasi sensor: interval perubahan acak (milidetik).
  SIMULATION_INTERVAL: 5000,

  // ------------------------------------------
  // MODE REAL-TIME (Firebase Realtime Database)
  // Kosongkan = mode SIMULASI.
  // Isi dengan URL database, contoh:
  //   "https://easy-park-lite-default-rtdb.asia-southeast1.firebasedatabase.app"
  // Lihat README.md bagian "Mode Real-Time".
  // ------------------------------------------
  FIREBASE_DB_URL: "https://easy-park-lite-default-rtdb.asia-southeast1.firebasedatabase.app",

  // ------------------------------------------
  // KONEKSI LANGSUNG KE ESP32 (WiFi yang sama)
  // Alamat IP ditampilkan di LCD / Serial Monitor alat.
  // Bisa juga diatur dari halaman Manajemen (tanpa mengubah file ini).
  // Contoh: "192.168.1.100". Kosongkan jika tidak dipakai.
  // ------------------------------------------
  ESP32_URL: "",
  ESP32_POLL_MS: 1000,     // ambil data tiap 1 detik
  ESP32_TIMEOUT_MS: 2500,  // dianggap terputus jika tidak menjawab

  // Node ESP32 dianggap offline jika tidak mengirim heartbeat selama ini (detik).
  NODE_OFFLINE_SECONDS: 90
};
