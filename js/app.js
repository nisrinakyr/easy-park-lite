// ==========================================
// EASY PARK LITE - APLIKASI WEB
// ==========================================

const STORAGE_KEY = "easypark_data_v4";
const ROLE_STORAGE_KEY = "easypark_demo_role";
const NOTIF_STORAGE_KEY = "easypark_notif";
const BOOKING_DURATION = CONFIG.BOOKING_MINUTES * 60 * 1000;
const STATUSES = ["kosong", "terisi", "reservasi"];

const STATUS_LABELS = {
  kosong: "Kosong",
  terisi: "Terisi",
  reservasi: "Direservasi",
  offline: "Offline"
};

// Kondisi awal simulasi.
const INITIAL_STATUS = {
  A02: "terisi",
  B02: "terisi"
};

const rolePages = {
  user: ["dashboard", "booking", "reservasi"],
  admin: ["dashboard", "manajemen", "laporan"]
};

const pageConfig = {
  dashboard: {
    title: "Dashboard Parkir",
    description: "Pantau ketersediaan slot parkir dengan mudah."
  },
  booking: {
    title: "Booking Parkir",
    description: "Pilih slot dan lakukan reservasi tempat parkir."
  },
  reservasi: {
    title: "Reservasi Saya",
    description: "Lihat status dan detail reservasi parkir."
  },
  manajemen: {
    title: "Manajemen Parkir",
    description: "Kelola slot, perangkat sensor, dan simulasi."
  },
  laporan: {
    title: "Laporan Parkir",
    description: "Analitik okupansi, jam sibuk, dan riwayat aktivitas."
  }
};

// ==========================================
// MEMUAT DATA
// ==========================================

function defaultData() {
  const now = Date.now();
  // Kondisi awal contoh hanya untuk mode simulasi.
  const initial = getMode() === "simulasi" ? INITIAL_STATUS : {};

  return {
    slots: CONFIG.SLOTS.map(id => ({
      id: id,
      status: initial[id] || "kosong",
      since: initial[id] ? now - 35 * 60000 : now
    })),
    reservation: null,
    activities: [],
    sessions: [],
    autoSimulation: true
  };
}

function loadData() {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY));

    const validSlots =
      stored &&
      Array.isArray(stored.slots) &&
      stored.slots.length === CONFIG.SLOTS.length &&
      CONFIG.SLOTS.every(id =>
        stored.slots.some(slot =>
          slot.id === id && slot.status in STATUS_LABELS
        )
      );

    if (validSlots) {
      const reservation = stored.reservation;
      const validReservation =
        reservation &&
        CONFIG.SLOTS.includes(reservation.slotId) &&
        typeof reservation.expiresAt === "number";

      return {
        slots: CONFIG.SLOTS.map(id => {
          const slot = stored.slots.find(item => item.id === id);
          return {
            id: id,
            status: slot.status,
            since: typeof slot.since === "number" ? slot.since : Date.now()
          };
        }),
        reservation: validReservation ? reservation : null,
        activities: Array.isArray(stored.activities)
          ? stored.activities.slice(0, 100)
          : [],
        sessions: Array.isArray(stored.sessions)
          ? stored.sessions.filter(s => s && s.start && s.end)
          : [],
        autoSimulation: stored.autoSimulation !== false
      };
    }
  } catch (error) {
    console.warn("Gagal membaca data lokal:", error);
  }

  return defaultData();
}

let data = loadData();
let selectedSlot = null;
let currentRole = "user";
let currentPage = "dashboard";
let wasAlmostFull = false;

// Data historis contoh untuk analitik (dibuat sekali saat halaman dibuka).
const sampleHistory = generateHistory(30);

try {
  if (localStorage.getItem(ROLE_STORAGE_KEY) === "admin") {
    currentRole = "admin";
  }
} catch (error) {
  console.warn("Preferensi role tidak dapat dibaca:", error);
}

// ==========================================
// PENYIMPANAN DAN RIWAYAT
// ==========================================

function saveData() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch (error) {
    console.warn("Penyimpanan browser tidak tersedia:", error);
  }
}

function addActivity(slotId, description) {
  data.activities.unshift({
    time: new Date().toISOString(),
    slot: slotId,
    description: description
  });

  data.activities = data.activities.slice(0, 100);
}

function getActivities() {
  if (!Live.enabled) return data.activities;

  return [...data.activities, ...Live.activities()]
    .sort((a, b) => new Date(b.time) - new Date(a.time))
    .slice(0, 100);
}

// ==========================================
// MODE DATA
//   simulasi : data contoh + simulasi sensor
//   esp32    : baca alat langsung lewat WiFi lokal
//   firebase : baca dari Firebase (bisa dibuka dari mana saja)
// Jembatan  : mode firebase + ESP32 diisi -> perangkat ini meneruskan
//             data alat ke Firebase.
// ==========================================

function getMode() {
  if (Live.enabled) return "firebase";
  if (Esp32.enabled) return "esp32";
  return "simulasi";
}

function gatewayActive() {
  return Live.enabled && Esp32.enabled && !Esp32.blocked;
}

// Semua sesi parkir untuk analitik.
// Jika data sensor asli belum mencapai 1 hari, data contoh dipakai
// supaya grafik tetap terisi (ditandai di halaman Laporan).
function getSessions() {
  const now = Date.now();
  const mode = getMode();
  let real;

  if (mode === "firebase") {
    real = Live.sessions(now);
  } else {
    const open = data.slots
      .filter(slot => slot.status === "terisi")
      .map(slot => ({ slot: slot.id, start: slot.since, end: now }));
    real = [...data.sessions, ...open];
  }

  const enoughData =
    mode !== "simulasi" && real.some(s => now - s.start > DAY);

  return {
    list: enoughData ? real : [...sampleHistory, ...real],
    sample: !enoughData
  };
}

// ==========================================
// PERUBAHAN STATUS SLOT (MODE SIMULASI)
// ==========================================

function setSlotStatus(slotId, status, source) {
  const slot = data.slots.find(item => item.id === slotId);
  if (!slot || slot.status === status) return;

  const now = Date.now();
  const previous = slot.status;

  // Kendaraan keluar -> catat sesi parkir.
  if (previous === "terisi") {
    data.sessions.push({ slot: slotId, start: slot.since, end: now });
    data.sessions = data.sessions.slice(-2000);
  }

  slot.status = status;
  slot.since = now;

  const reservation = data.reservation;
  if (reservation && reservation.slotId === slotId) {
    if (status === "terisi") {
      addActivity(slotId, `Kendaraan ${reservation.plate} tiba, reservasi selesai`);
      data.reservation = null;
      if (getMode() === "esp32") Esp32.reserve(slotId, false);
      saveData();
      return;
    }
    if (status === "kosong") {
      data.reservation = null;
    }
  }

  const messages = {
    sensor: {
      terisi: "Sensor: kendaraan masuk",
      kosong: previous === "offline"
        ? "Sensor kembali terbaca"
        : "Sensor: kendaraan keluar",
      offline: "Sensor tidak terbaca (cek kabel)"
    }
  };

  addActivity(
    slotId,
    (messages[source] && messages[source][status]) ||
      `Status ${STATUS_LABELS[previous].toLowerCase()} menjadi ${STATUS_LABELS[status].toLowerCase()}`
  );

  saveData();
}

// Sinkronkan status slot dari Firebase (mode live).
function syncFromLive() {
  const now = Date.now();

  data.slots.forEach(slot => {
    const status = Live.slotStatus(slot.id, now);
    if (slot.status !== status) {
      const sensor = Live.sensors[slot.id];
      slot.status = status;
      slot.since = status !== "reservasi" && sensor && typeof sensor.ts === "number"
        ? sensor.ts
        : now;
    }
  });

  // Reservasi lokal berakhir jika kendaraan sudah terdeteksi
  // atau data reservasi di server sudah dihapus.
  const reservation = data.reservation;
  if (reservation) {
    const sensor = Live.sensors[reservation.slotId];
    if (sensor && sensor.occupied) {
      addActivity(reservation.slotId, `Kendaraan ${reservation.plate} tiba, reservasi selesai`);
      data.reservation = null;
      Live.setReserved(reservation.slotId, null).catch(() => {});
    } else if (!Live.reserved[reservation.slotId] && Live.loaded.has("parking/reserved")) {
      data.reservation = null;
    }
  }

  saveData();
}

// ==========================================
// SINKRONISASI ESP32 (MODE LOKAL)
// ==========================================

function syncFromEsp32() {
  // Saat koneksi putus, status terakhir dipertahankan.
  if (!Esp32.online) return;

  data.slots.forEach(slot => {
    const sensor = Esp32.sensorStatus(slot.id);
    const reserved = data.reservation && data.reservation.slotId === slot.id;
    let target;

    if (sensor === null) target = "offline";
    else if (sensor === "terisi") target = "terisi";
    else target = reserved ? "reservasi" : "kosong";

    if (slot.status !== target) setSlotStatus(slot.id, target, "sensor");
  });
}

// ==========================================
// JEMBATAN ESP32 -> FIREBASE
// Perangkat yang satu WiFi dengan alat meneruskan data ke Firebase,
// sehingga dashboard online (GitHub Pages) ikut ter-update.
// ==========================================

const gateway = {
  sent: {},        // status terakhir yang dikirim per slot
  occupied: {},    // status terisi terakhir (untuk event masuk/keluar)
  reserveSent: {}, // status LED reservasi terakhir per slot
  lastBeat: 0,
  busy: false
};

async function gatewaySyncSensors() {
  if (!gatewayActive() || !Esp32.online || gateway.busy) return;
  gateway.busy = true;

  try {
    for (const id of CONFIG.SLOTS) {
      const status = Esp32.sensorStatus(id);
      const key = status || "error";
      if (gateway.sent[id] === key) continue;

      try {
        if (status === null) {
          await Live.write("DELETE", `parking/sensors/${id}`);
        } else {
          const occupied = status === "terisi";
          const reading = Esp32.readings[id];

          await Live.write("PUT", `parking/sensors/${id}`, {
            occupied: occupied,
            distance: Math.round(reading.distance || 0),
            ts: { ".sv": "timestamp" }
          });

          if (occupied !== Boolean(gateway.occupied[id])) {
            await Live.write("POST", "parking/events", {
              slot: id,
              occupied: occupied,
              ts: { ".sv": "timestamp" }
            });
          }
          gateway.occupied[id] = occupied;
        }
        gateway.sent[id] = key;
      } catch (error) {
        console.warn("Gagal meneruskan data sensor ke Firebase:", error);
      }
    }

    if (Date.now() - gateway.lastBeat > 30000) {
      gateway.lastBeat = Date.now();
      await Live.write("PUT", "parking/nodes/esp32-lokal", {
        lastSeen: { ".sv": "timestamp" },
        slots: Object.keys(Esp32.readings).join(", ") || "-",
        ip: Esp32.url
      });
    }
  } catch (error) {
    console.warn("Heartbeat jembatan gagal:", error);
  } finally {
    gateway.busy = false;
  }
}

// Reservasi dari Firebase -> LED di alat. Juga membersihkan reservasi kedaluwarsa.
function gatewaySyncReservations() {
  if (!gatewayActive() || !Esp32.online) return;
  const now = Date.now();

  CONFIG.SLOTS.forEach(id => {
    const reservation = Live.reserved[id];

    if (reservation && reservation.expiresAt <= now) {
      Live.setReserved(id, null).catch(() => {});
    }

    const want = Boolean(reservation && reservation.expiresAt > now) &&
      Esp32.sensorStatus(id) !== "terisi";

    if (gateway.reserveSent[id] !== want) {
      gateway.reserveSent[id] = want;
      Esp32.reserve(id, want);
    }
  });
}

// ==========================================
// ICONS
// ==========================================

function refreshIcons() {
  if (window.lucide && typeof window.lucide.createIcons === "function") {
    window.lucide.createIcons();
  }
}

// ==========================================
// ROLE SWITCHER
// ==========================================

function updateRoleButtons() {
  document.querySelectorAll(".role-btn").forEach(button => {
    const active = button.dataset.role === currentRole;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
}

function switchRole(role) {
  if (!rolePages[role]) return;

  currentRole = role;
  selectedSlot = null;

  try {
    localStorage.setItem(ROLE_STORAGE_KEY, role);
  } catch (error) {
    console.warn("Role tidak dapat disimpan:", error);
  }

  updateRoleButtons();
  navigate("dashboard");
}

document.querySelectorAll(".role-btn").forEach(button => {
  button.addEventListener("click", () => switchRole(button.dataset.role));
});

// ==========================================
// NAVIGASI HALAMAN
// ==========================================

function navigate(page) {
  if (!rolePages[currentRole].includes(page)) {
    page = "dashboard";
  }

  currentPage = page;

  document.querySelectorAll(".page").forEach(element => {
    element.classList.remove("active");
  });

  document.getElementById(`page-${page}`).classList.add("active");

  document.querySelectorAll(".nav-link").forEach(link => {
    const linkPage = link.dataset.page;
    const allowed = rolePages[currentRole].includes(linkPage);

    link.style.display = allowed ? "flex" : "none";
    link.classList.toggle("active", linkPage === page);
  });

  let title = pageConfig[page].title;
  let description = pageConfig[page].description;

  if (page === "dashboard" && currentRole === "admin") {
    title = "Dashboard Pengelola";
    description = "Pantau kapasitas dan kondisi area parkir.";
  }

  document.getElementById("page-title").textContent = title;
  document.getElementById("page-description").textContent = description;
  document.getElementById("role-indicator").textContent =
    currentRole === "user" ? "Mode Pengguna" : "Mode Pengelola";

  document.body.classList.toggle("role-user", currentRole === "user");
  document.body.classList.toggle("role-admin", currentRole === "admin");

  updateWelcomeBanner();

  if (window.location.hash !== `#${page}`) {
    history.replaceState(null, "", `#${page}`);
  }

  renderAll();
  window.scrollTo(0, 0);
}

document.querySelectorAll(".nav-link").forEach(link => {
  link.addEventListener("click", event => {
    event.preventDefault();
    navigate(link.dataset.page);
  });
});

window.addEventListener("hashchange", () => {
  navigate(window.location.hash.replace("#", ""));
});

// ==========================================
// BANNER & STATUS KONEKSI
// ==========================================

function updateWelcomeBanner() {
  const title = document.getElementById("welcome-title");
  const description = document.getElementById("welcome-description");

  if (currentRole === "admin") {
    title.textContent = "Dashboard Pengelola Parkir";
    description.textContent =
      "Pantau kapasitas, reservasi, dan kondisi slot parkir dalam satu dashboard.";
  } else {
    title.textContent = "Selamat Datang di Easy Park Lite";
    description.textContent =
      "Temukan slot parkir tersedia dan lakukan reservasi dengan mudah.";
  }
}

function renderConnectionBadge() {
  const badge = document.getElementById("connection-badge");
  const text = badge.querySelector("span");

  badge.classList.remove("live", "offline");

  const mode = getMode();

  if (mode === "simulasi") {
    text.textContent = "Simulasi";
  } else if (mode === "esp32") {
    const ok = Esp32.online;
    badge.classList.add(ok ? "live" : "offline");
    text.textContent = Esp32.blocked
      ? "ESP32 · Diblokir (https)"
      : ok ? "ESP32 · Terhubung" : "ESP32 · Terputus";
  } else if (Live.connected) {
    badge.classList.add("live");
    text.textContent = gatewayActive()
      ? (Esp32.online ? "Live · Jembatan ESP32 aktif" : "Live · ESP32 terputus")
      : "Live · Terhubung";
  } else {
    badge.classList.add("offline");
    text.textContent = "Live · Menyambung...";
  }
}

// ==========================================
// STATISTIK DAN OKUPANSI
// ==========================================

function getStats() {
  const count = status => data.slots.filter(slot => slot.status === status).length;

  const total = data.slots.length;
  const kosong = count("kosong");
  const terisi = count("terisi");
  const reservasi = count("reservasi");
  const offline = count("offline");
  const used = terisi + reservasi;
  const occupancy = total > 0 ? Math.round((used / total) * 100) : 0;

  return { total, kosong, terisi, reservasi, offline, used, occupancy };
}

function updateStats() {
  const stats = getStats();

  document.querySelectorAll("[data-stat]").forEach(element => {
    element.textContent = stats[element.dataset.stat] ?? 0;
  });

  document.getElementById("occupancy-percent").textContent = `${stats.occupancy}%`;
  document.getElementById("occupancy-bar").style.width = `${stats.occupancy}%`;
  document.getElementById("dashboard-occupancy").textContent = `${stats.occupancy}%`;
  document.getElementById("used-slots-label").textContent =
    `${stats.used} dari ${stats.total}`;
  document.getElementById("dashboard-progress").style.width = `${stats.occupancy}%`;

  document.querySelector(".occupancy-circle").style.background = `conic-gradient(
    #0879bf 0%,
    #0879bf ${stats.occupancy}%,
    #e6f0f9 ${stats.occupancy}%,
    #e6f0f9 100%
  )`;

  const availability = document.getElementById("parking-availability");
  const infoBox = availability.closest(".info-box");
  const almostFull = isAlmostFull(stats);

  infoBox.classList.toggle("warning", almostFull);

  if (stats.kosong === 0) {
    availability.textContent = "Parkir penuh. Seluruh slot sedang digunakan atau direservasi.";
  } else if (almostFull) {
    availability.textContent = `Parkir hampir penuh. Tersisa ${stats.kosong} slot kosong.`;
  } else {
    availability.textContent = `Tersedia ${stats.kosong} slot parkir yang dapat digunakan.`;
  }

  document.querySelectorAll("[data-stat-label]").forEach(element => {
    element.textContent = `${stats.kosong} dari ${stats.total} kosong`;
  });

  // Papan info gerbang (simulasi tampilan OLED).
  document.getElementById("oled-available").textContent = stats.kosong;
  document.getElementById("oled-total").textContent = stats.total;
}

function isAlmostFull(stats) {
  return stats.total > 0 && stats.occupancy >= CONFIG.ALMOST_FULL_PERCENT;
}

// ==========================================
// NOTIFIKASI "PARKIR HAMPIR PENUH"
// ==========================================

function showToast(message, type = "info") {
  const container = document.getElementById("toast-container");
  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  toast.setAttribute("role", "status");

  const icon = document.createElement("i");
  icon.setAttribute("data-lucide", type === "warning" ? "bell-ring" : "info");

  const text = document.createElement("span");
  text.textContent = message;

  toast.append(icon, text);
  container.appendChild(toast);
  refreshIcons();

  setTimeout(() => toast.classList.add("hide"), 4500);
  setTimeout(() => toast.remove(), 5000);
}

function notificationsEnabled() {
  try {
    return localStorage.getItem(NOTIF_STORAGE_KEY) === "on";
  } catch (error) {
    return false;
  }
}

function checkAlmostFull() {
  const stats = getStats();
  const almostFull = isAlmostFull(stats);

  if (almostFull && !wasAlmostFull) {
    const message = stats.kosong === 0
      ? "Parkir penuh! Tidak ada slot kosong."
      : `Parkir hampir penuh! Tersisa ${stats.kosong} slot kosong.`;

    showToast(message, "warning");

    if (
      notificationsEnabled() &&
      "Notification" in window &&
      Notification.permission === "granted"
    ) {
      new Notification("Easy Park Lite", { body: message, icon: "assets/logo.png" });
    }
  }

  wasAlmostFull = almostFull;
}

function renderNotificationButton() {
  const button = document.getElementById("notif-btn");
  const label = button.querySelector("span");
  const enabled = notificationsEnabled();

  button.classList.toggle("active", enabled);
  button.setAttribute("aria-pressed", String(enabled));
  label.textContent = enabled
    ? "Notifikasi hampir penuh: aktif"
    : "Aktifkan notifikasi hampir penuh";
}

document.getElementById("notif-btn").addEventListener("click", async () => {
  const enabled = notificationsEnabled();

  if (!enabled && "Notification" in window && Notification.permission === "default") {
    try {
      await Notification.requestPermission();
    } catch (error) {
      console.warn("Izin notifikasi gagal:", error);
    }
  }

  try {
    localStorage.setItem(NOTIF_STORAGE_KEY, enabled ? "off" : "on");
  } catch (error) {
    console.warn("Preferensi notifikasi tidak dapat disimpan:", error);
  }

  showToast(
    enabled
      ? "Notifikasi dimatikan."
      : "Notifikasi aktif. Kamu akan diberi tahu saat parkir hampir penuh."
  );
  renderNotificationButton();
});

// ==========================================
// PREDIKSI JAM SIBUK
// ==========================================

function renderPrediction() {
  const prediction = predictForToday(getSessions().list);
  const peak = prediction.peak;
  const word = peak.value >= CONFIG.ALMOST_FULL_PERCENT ? "penuh" : "ramai";

  document.querySelectorAll("[data-prediction='peak']").forEach(element => {
    element.textContent =
      `Pada ${prediction.dayType}, parkir biasanya ${word} sekitar pukul ` +
      `${formatHour(peak.start)}–${formatHour(peak.end)}.`;
  });

  document.querySelectorAll("[data-prediction='next']").forEach(element => {
    element.textContent =
      `Perkiraan okupansi pukul ${formatHour(prediction.nextHour)}: ` +
      `±${Math.round(prediction.nextHourValue)}%`;
  });
}

// ==========================================
// DENAH PARKIR
// ==========================================

function createSlotElement(slot) {
  const button = document.createElement("button");

  button.type = "button";
  button.className = `slot ${slot.status}`;

  if (selectedSlot === slot.id && slot.status === "kosong" && currentRole === "user") {
    button.classList.add("selected");
  }

  const icon = document.createElement("i");
  icon.setAttribute("data-lucide", slot.status === "offline" ? "wifi-off" : "car-front");

  const label = document.createElement("span");
  label.textContent = slot.id;

  const status = document.createElement("small");
  status.textContent = STATUS_LABELS[slot.status];

  button.append(icon, label, status);

  const distance = getDistance(slot.id);
  if (distance !== null && slot.status !== "offline") {
    const distanceText = document.createElement("small");
    distanceText.className = "slot-distance";
    distanceText.textContent = `${Math.round(distance)} cm`;
    button.appendChild(distanceText);
  }

  button.setAttribute("aria-label", `Slot ${slot.id}, ${STATUS_LABELS[slot.status]}`);

  const selectable = slot.status === "kosong" && currentRole === "user";
  button.disabled = !selectable;

  if (selectable) {
    button.addEventListener("click", () => {
      selectedSlot = slot.id;
      renderParking();
    });
  }

  return button;
}

// Jarak terbaca sensor (cm), jika tersedia.
function getDistance(slotId) {
  const mode = getMode();
  let value = null;

  if (mode === "esp32" && Esp32.online && Esp32.readings[slotId]) {
    value = Esp32.readings[slotId].distance;
  } else if (mode === "firebase" && Live.sensors[slotId]) {
    value = Live.sensors[slotId].distance;
  }

  return typeof value === "number" ? value : null;
}

function renderParkingArea(context) {
  const rowA = document.getElementById(`${context}-row-a`);
  const rowB = document.getElementById(`${context}-row-b`);

  rowA.replaceChildren();
  rowB.replaceChildren();

  const half = Math.ceil(data.slots.length / 2);

  data.slots.forEach((slot, index) => {
    const element = createSlotElement(slot);
    const firstRow = /^[A-Za-z]/.test(slot.id)
      ? slot.id[0].toUpperCase() === CONFIG.SLOTS[0][0].toUpperCase()
      : index < half;

    (firstRow ? rowA : rowB).appendChild(element);
  });

  // Kolom menyesuaikan jumlah slot (maks. 4 per baris).
  [rowA, rowB].forEach(row => {
    const count = Math.min(Math.max(row.children.length, 1), 4);
    row.style.gridTemplateColumns = `repeat(${count}, minmax(0, 1fr))`;
    row.hidden = row.children.length === 0;
  });
}

function renderParking() {
  const selectedIsAvailable = data.slots.some(
    slot => slot.id === selectedSlot && slot.status === "kosong"
  );

  if (!selectedIsAvailable || currentRole !== "user") {
    selectedSlot = null;
  }

  renderParkingArea("dashboard");
  renderParkingArea("booking");

  document.getElementById("selected-slot").value = selectedSlot || "";
  document.getElementById("dashboard-book-btn").disabled = !selectedSlot;
  document.getElementById("dashboard-selection").textContent = selectedSlot
    ? `Slot ${selectedSlot} tersedia untuk booking.`
    : "Pilih slot kosong untuk melanjutkan booking.";

  refreshIcons();
}

document.getElementById("dashboard-book-btn").addEventListener("click", () => {
  if (selectedSlot && currentRole === "user") {
    navigate("booking");
  }
});

// ==========================================
// BOOKING PARKIR
// ==========================================

document.getElementById("booking-form").addEventListener("submit", async event => {
  event.preventDefault();

  if (currentRole !== "user") return;

  const message = document.getElementById("booking-message");
  message.textContent = "";

  checkExpiredReservation();

  if (data.reservation) {
    message.textContent = "Masih ada reservasi aktif. Batalkan terlebih dahulu.";
    return;
  }

  const name = document.getElementById("customer-name").value.trim();
  const plate = document.getElementById("vehicle-plate").value
    .trim().toUpperCase().replace(/\s+/g, " ");
  const vehicleType = document.getElementById("vehicle-type").value;
  const slot = data.slots.find(item => item.id === selectedSlot);

  if (!slot || slot.status !== "kosong") {
    message.textContent = "Pilih slot parkir yang masih kosong.";
    return;
  }

  if (!name || !plate || !vehicleType) {
    message.textContent = "Lengkapi semua data kendaraan.";
    return;
  }

  if (!/^[A-Z]{1,2} ?\d{1,4} ?[A-Z]{0,3}$/.test(plate)) {
    message.textContent = "Format nomor kendaraan tidak valid. Contoh: L 1234 AB";
    return;
  }

  const now = Date.now();
  const reservation = {
    id: `EP-${String(now).slice(-6)}`,
    slotId: slot.id,
    name: name,
    plate: plate,
    vehicleType: vehicleType,
    createdAt: now,
    expiresAt: now + BOOKING_DURATION
  };

  if (Live.enabled) {
    try {
      await Live.setReserved(slot.id, {
        expiresAt: reservation.expiresAt,
        code: reservation.id
      });
    } catch (error) {
      message.textContent = `Booking gagal dikirim ke server: ${error.message}`;
      return;
    }
  }

  data.reservation = reservation;
  slot.status = "reservasi";
  slot.since = now;

  addActivity(slot.id, `Booking dibuat untuk ${plate}`);
  if (getMode() === "esp32") Esp32.reserve(slot.id, true);
  saveData();

  selectedSlot = null;
  document.getElementById("booking-form").reset();
  showToast(`Slot ${slot.id} berhasil direservasi selama ${CONFIG.BOOKING_MINUTES} menit.`);
  navigate("reservasi");
});

// ==========================================
// TIMER RESERVASI
// ==========================================

function formatCountdown(milliseconds) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function releaseReservation(description) {
  const reservation = data.reservation;
  if (!reservation) return;

  const slot = data.slots.find(item => item.id === reservation.slotId);
  if (slot && slot.status === "reservasi") {
    slot.status = "kosong";
    slot.since = Date.now();
  }

  if (Live.enabled) {
    Live.setReserved(reservation.slotId, null).catch(error => {
      console.warn("Gagal menghapus reservasi di server:", error);
    });
  } else if (getMode() === "esp32") {
    Esp32.reserve(reservation.slotId, false);
  }

  addActivity(reservation.slotId, description);
  data.reservation = null;
  saveData();
}

function checkExpiredReservation() {
  const reservation = data.reservation;
  if (!reservation || Date.now() < reservation.expiresAt) return false;

  releaseReservation("Reservasi kedaluwarsa");
  showToast(`Reservasi slot ${reservation.slotId} kedaluwarsa dan dilepas.`);
  return true;
}

// ==========================================
// TAMPILAN RESERVASI
// ==========================================

function makeDetailRow(label, value) {
  const row = document.createElement("div");
  row.className = "detail-row";

  const title = document.createElement("span");
  title.textContent = label;

  const description = document.createElement("strong");
  description.textContent = value;

  row.append(title, description);
  return row;
}

function renderReservation() {
  const container = document.getElementById("reservation-container");
  container.replaceChildren();

  const reservation = data.reservation;

  if (!reservation) {
    const empty = document.createElement("div");
    empty.className = "empty-state";

    const title = document.createElement("h3");
    title.textContent = "Belum Ada Reservasi Aktif";

    const description = document.createElement("p");
    description.textContent =
      "Silakan pilih slot parkir dan lakukan booking terlebih dahulu.";

    const button = document.createElement("button");
    button.className = "btn btn-primary";
    button.textContent = "Booking Sekarang";
    button.addEventListener("click", () => navigate("booking"));

    empty.append(title, description, button);
    container.appendChild(empty);
    return;
  }

  const card = document.createElement("div");
  card.className = "reservation-card";

  const heading = document.createElement("h3");
  heading.textContent = "Reservasi Aktif";
  card.appendChild(heading);

  [
    ["Kode Booking", reservation.id],
    ["Slot Parkir", reservation.slotId],
    ["Nama Pengendara", reservation.name],
    ["Nomor Kendaraan", reservation.plate],
    ["Jenis Kendaraan", reservation.vehicleType],
    ["Waktu Booking", new Date(reservation.createdAt).toLocaleString("id-ID")]
  ].forEach(([label, value]) => card.appendChild(makeDetailRow(label, value)));

  const countdown = document.createElement("div");
  countdown.className = "countdown-box";

  const countdownTitle = document.createElement("p");
  countdownTitle.textContent = "Sisa Waktu Reservasi";

  const countdownValue = document.createElement("h2");
  countdownValue.id = "countdown";
  countdownValue.textContent = formatCountdown(reservation.expiresAt - Date.now());

  const countdownNote = document.createElement("small");
  countdownNote.textContent =
    "Slot otomatis dilepas jika kendaraan belum terdeteksi sensor.";

  countdown.append(countdownTitle, countdownValue, countdownNote);
  card.appendChild(countdown);

  const actions = document.createElement("div");
  actions.className = "button-row";

  if (getMode() === "simulasi") {
    const arriveButton = document.createElement("button");
    arriveButton.className = "btn btn-primary";
    arriveButton.textContent = "Simulasikan Kendaraan Tiba";
    arriveButton.addEventListener("click", () => {
      setSlotStatus(reservation.slotId, "terisi", "sensor");
      showToast(`Kendaraan terdeteksi di slot ${reservation.slotId}. Selamat parkir!`);
      renderAll();
    });
    actions.appendChild(arriveButton);
  }

  const cancelButton = document.createElement("button");
  cancelButton.className = "btn btn-danger";
  cancelButton.textContent = "Batalkan Reservasi";
  cancelButton.addEventListener("click", cancelReservation);
  actions.appendChild(cancelButton);

  card.appendChild(actions);
  container.appendChild(card);
}

function cancelReservation() {
  if (!data.reservation) return;

  if (!confirm(`Batalkan reservasi slot ${data.reservation.slotId}?`)) return;

  releaseReservation("Reservasi dibatalkan");
  renderAll();
}

// ==========================================
// MANAJEMEN PARKIR
// ==========================================

function renderManagement() {
  const table = document.getElementById("management-table");
  table.replaceChildren();

  data.slots.forEach(slot => {
    const row = document.createElement("tr");

    const slotCell = document.createElement("td");
    slotCell.textContent = slot.id;

    const statusCell = document.createElement("td");
    const badge = document.createElement("span");
    badge.className = `status-badge status-${slot.status}`;
    badge.textContent = STATUS_LABELS[slot.status];
    statusCell.appendChild(badge);

    const sinceCell = document.createElement("td");
    sinceCell.textContent = new Date(slot.since).toLocaleTimeString("id-ID", {
      hour: "2-digit",
      minute: "2-digit"
    });

    const actionCell = document.createElement("td");
    const select = document.createElement("select");
    select.className = "status-select";

    if (slot.status === "offline") {
      const option = document.createElement("option");
      option.value = "offline";
      option.textContent = STATUS_LABELS.offline;
      select.appendChild(option);
    }
    select.setAttribute("aria-label", `Ubah status slot ${slot.id}`);

    STATUSES.forEach(value => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = STATUS_LABELS[value];
      select.appendChild(option);
    });

    select.value = slot.status;

    const hasActiveBooking = data.reservation && data.reservation.slotId === slot.id;

    if (getMode() !== "simulasi") {
      select.disabled = true;
      select.title = "Status dikendalikan sensor.";
    } else if (hasActiveBooking) {
      select.disabled = true;
      select.title = "Batalkan atau tunggu reservasi aktif berakhir.";
    }

    select.addEventListener("change", () => {
      if (currentRole !== "admin") return;
      setSlotStatus(slot.id, select.value, "manual");
      renderAll();
    });

    actionCell.appendChild(select);
    row.append(slotCell, statusCell, sinceCell, actionCell);
    table.appendChild(row);
  });

  renderDevices();
  renderEsp32Panel();

  const toggle = document.getElementById("auto-sim-toggle");
  toggle.checked = data.autoSimulation;
  document.getElementById("simulation-panel").hidden = getMode() !== "simulasi";
}

function renderEsp32Panel() {
  const input = document.getElementById("esp32-input");
  const status = document.getElementById("esp32-status");

  if (document.activeElement !== input) {
    input.value = Esp32.url.replace(/^https?:\/\//, "");
  }

  document.getElementById("esp32-clear").hidden = !Esp32.enabled;
  status.className = "esp32-status";

  if (!Esp32.enabled) {
    status.textContent = "Belum diatur. Isi alamat IP yang tampil di LCD alat.";
  } else if (Esp32.blocked) {
    status.classList.add("warning");
    status.textContent =
      "Halaman https (GitHub Pages) tidak bisa menghubungi ESP32 lokal. " +
      "Buka index.html dari laptop yang satu WiFi dengan alat.";
  } else if (Esp32.online) {
    status.classList.add("ok");
    const ids = Object.keys(Esp32.readings);
    status.textContent =
      `Terhubung · sensor ${ids.join(", ") || "-"}` +
      (gatewayActive() ? " · diteruskan ke Firebase" : "");
  } else {
    status.classList.add("error");
    status.textContent =
      "Tidak ada jawaban. Pastikan laptop dan ESP32 di WiFi yang sama dan IP-nya benar.";
  }
}

document.getElementById("esp32-form").addEventListener("submit", event => {
  event.preventDefault();
  const value = document.getElementById("esp32-input").value;
  if (!value.trim()) return;

  const fromSimulation = getMode() === "simulasi";
  Esp32.setUrl(value);

  // Riwayat simulasi dibersihkan supaya tidak tercampur data alat asli.
  if (fromSimulation) {
    data = defaultData();
    saveData();
  }

  showToast(`Menghubungkan ke ESP32 ${Esp32.url}...`);
  renderAll();
});

document.getElementById("esp32-clear").addEventListener("click", () => {
  Esp32.setUrl("");
  showToast("Koneksi ESP32 diputus.");
  renderAll();
});

function renderDevices() {
  const list = document.getElementById("device-list");
  list.replaceChildren();

  let nodes;

  if (getMode() === "firebase") {
    nodes = Live.nodeList();
  } else if (getMode() === "esp32") {
    nodes = [{
      id: "lokal",
      slots: Object.keys(Esp32.readings).join(", ") || "-",
      online: Esp32.online,
      detail: Esp32.url
    }];
  } else {
    // Mode simulasi: 1 ESP32 menangani 3 slot (sesuai desain 2-4 sensor/node).
    nodes = [];
    for (let i = 0; i < CONFIG.SLOTS.length; i += 3) {
      const slots = CONFIG.SLOTS.slice(i, i + 3);
      nodes.push({
        id: `node-${i / 3 + 1}`,
        slots: slots.join(", "),
        online: true,
        simulated: true
      });
    }
  }

  if (nodes.length === 0) {
    const empty = document.createElement("p");
    empty.className = "muted-text";
    empty.textContent = "Belum ada perangkat ESP32 yang mengirim data.";
    list.appendChild(empty);
    return;
  }

  nodes.forEach(node => {
    const item = document.createElement("div");
    item.className = `device-item ${node.online ? "online" : "offline"}`;

    const icon = document.createElement("i");
    icon.setAttribute("data-lucide", "cpu");

    const info = document.createElement("div");
    const name = document.createElement("strong");
    name.textContent = `ESP32 ${node.id}`;
    const detail = document.createElement("small");
    detail.textContent = node.simulated
      ? `Slot ${node.slots} · simulasi`
      : `Slot ${node.slots}` +
        (node.rssi ? ` · sinyal ${node.rssi} dBm` : "") +
        (node.detail ? ` · ${node.detail}` : "");
    info.append(name, detail);

    const status = document.createElement("span");
    status.className = "device-status";
    status.textContent = node.online ? "Online" : "Offline";

    item.append(icon, info, status);
    list.appendChild(item);
  });

  const offline = nodes.filter(node => !node.online);
  if (offline.length && currentRole === "admin" && currentPage === "manajemen") {
    const alert = document.createElement("div");
    alert.className = "info-box warning";
    alert.textContent =
      `Perhatian: ${offline.map(n => n.id).join(", ")} offline. Cek daya atau WiFi perangkat.`;
    list.appendChild(alert);
  }
}

document.getElementById("auto-sim-toggle").addEventListener("change", event => {
  data.autoSimulation = event.target.checked;
  saveData();
  showToast(data.autoSimulation ? "Simulasi sensor otomatis berjalan." : "Simulasi sensor dihentikan.");
});

document.getElementById("reset-data").addEventListener("click", () => {
  if (!confirm("Reset semua data simulasi (status slot, reservasi, riwayat)?")) return;

  data = defaultData();
  saveData();
  showToast("Data simulasi direset.");
  renderAll();
});

// Simulasi sensor: kendaraan datang & pergi secara acak.
function simulateSensorTick() {
  if (getMode() !== "simulasi" || !data.autoSimulation) return;

  const candidates = data.slots.filter(slot => slot.status !== "reservasi");
  if (!candidates.length) return;

  const slot = candidates[Math.floor(Math.random() * candidates.length)];
  const hour = new Date().getHours();
  const busy = ARRIVAL_PROFILE[hour] || 0.05;

  if (slot.status === "kosong" && Math.random() < 0.25 + busy) {
    setSlotStatus(slot.id, "terisi", "sensor");
    renderAll();
  } else if (slot.status === "terisi" && Math.random() < 0.35) {
    setSlotStatus(slot.id, "kosong", "sensor");
    renderAll();
  }
}

// ==========================================
// LAPORAN & ANALITIK
// ==========================================

let analyticsChart = null;
let chartView = "hour";
let chartRange = 7;

function shortDate(time) {
  return new Date(time).toLocaleDateString("id-ID", { day: "numeric", month: "short" });
}

function getChartData() {
  const sessions = getSessions().list;

  if (chartView === "day") {
    const daily = dailyOccupancy(sessions, chartRange);
    return {
      labels: daily.map(item =>
        new Date(item.date).toLocaleDateString("id-ID", { weekday: "short", day: "numeric" })
      ),
      values: daily.map(item => (item.value === null ? null : Math.round(item.value))),
      title: `Rata-rata okupansi harian (jam ${formatHour(CONFIG.OPEN_HOUR)}–${formatHour(CONFIG.CLOSE_HOUR)})`
    };
  }

  if (chartView === "week") {
    const weekly = weeklyOccupancy(sessions, 4);
    return {
      labels: weekly.map(item => `${shortDate(item.start)}–${shortDate(item.start + 6 * DAY)}`),
      values: weekly.map(item => Math.round(item.value)),
      title: "Rata-rata okupansi mingguan (4 minggu terakhir)"
    };
  }

  const hourly = hourlyAverage(sessions, chartRange);
  const hours = [];
  for (let h = CONFIG.OPEN_HOUR; h < CONFIG.CLOSE_HOUR; h++) hours.push(h);
  const peak = findPeakRange(hourly);

  return {
    labels: hours.map(formatHour),
    values: hours.map(h => Math.round(hourly[h])),
    highlight: hours.map(h => h >= peak.start && h < peak.end),
    title: `Rata-rata okupansi per jam (${chartRange} hari terakhir)`
  };
}

function renderChart() {
  const canvas = document.getElementById("occupancy-chart");
  if (!canvas || !window.Chart || currentPage !== "laporan") return;

  const chartData = getChartData();
  document.getElementById("chart-title").textContent = chartData.title;
  document.getElementById("chart-note").hidden = !chartData.highlight;

  const colors = chartData.values.map((_, i) =>
    chartData.highlight && chartData.highlight[i] ? "#073384" : "#0879bf"
  );

  if (analyticsChart) {
    analyticsChart.data.labels = chartData.labels;
    analyticsChart.data.datasets[0].data = chartData.values;
    analyticsChart.data.datasets[0].backgroundColor = colors;
    analyticsChart.update("none");
    return;
  }

  analyticsChart = new Chart(canvas, {
    type: "bar",
    data: {
      labels: chartData.labels,
      datasets: [{
        label: "Okupansi",
        data: chartData.values,
        backgroundColor: colors,
        borderRadius: { topLeft: 4, topRight: 4 },
        borderSkipped: "bottom",
        maxBarThickness: 24
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: context =>
              context.parsed.y === null ? "Belum ada data" : `Okupansi ${context.parsed.y}%`
          }
        }
      },
      scales: {
        y: {
          min: 0,
          max: 100,
          ticks: { stepSize: 25, callback: value => `${value}%`, color: "#64748b" },
          grid: { color: "#edf2f8" },
          border: { display: false }
        },
        x: {
          ticks: { color: "#64748b", maxRotation: 0, autoSkip: true },
          grid: { display: false }
        }
      }
    }
  });
}

function renderAnalytics() {
  if (currentPage !== "laporan") return;

  const sessionInfo = getSessions();
  const sessions = sessionInfo.list;
  const now = Date.now();
  const today = startOfDay(now);
  const hourly = hourlyAverage(sessions, chartRange);
  const peak = findPeakRange(hourly);
  const quiet = findQuietRange(hourly);
  const duration = averageDuration(sessions, today - chartRange * DAY, today);

  document.getElementById("kpi-peak").textContent =
    `${formatHour(peak.start)}–${formatHour(peak.end)}`;
  document.getElementById("kpi-peak-note").textContent =
    `Rata-rata okupansi ${Math.round(peak.value)}%`;
  document.getElementById("kpi-quiet").textContent =
    `${formatHour(quiet.start)}–${formatHour(quiet.end)}`;
  document.getElementById("kpi-quiet-note").textContent =
    `Rata-rata okupansi ${Math.round(quiet.value)}%`;
  document.getElementById("kpi-duration").textContent = formatDuration(duration.minutes);
  document.getElementById("kpi-duration-note").textContent =
    `Dari ${duration.count.toLocaleString("id-ID")} kendaraan`;
  document.getElementById("kpi-vehicles").textContent =
    Math.round(duration.count / chartRange).toLocaleString("id-ID");

  document.getElementById("analytics-source").textContent = sessionInfo.sample
    ? "Data historis contoh (simulasi)"
    : "Data sensor";

  document.getElementById("range-select").disabled = chartView === "week";

  renderChart();
}

document.querySelectorAll(".chart-tab").forEach(tab => {
  tab.addEventListener("click", () => {
    chartView = tab.dataset.view;
    document.querySelectorAll(".chart-tab").forEach(item => {
      const active = item === tab;
      item.classList.toggle("active", active);
      item.setAttribute("aria-selected", String(active));
    });
    renderAnalytics();
  });
});

document.getElementById("range-select").addEventListener("change", event => {
  chartRange = Number(event.target.value);
  renderAnalytics();
});

function renderActivities() {
  const table = document.getElementById("activity-table");
  table.replaceChildren();

  const activities = getActivities();

  if (activities.length === 0) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 3;
    cell.textContent = "Belum ada aktivitas.";
    cell.className = "muted-text";
    row.appendChild(cell);
    table.appendChild(row);
    return;
  }

  activities.slice(0, 30).forEach(activity => {
    const row = document.createElement("tr");

    const timeCell = document.createElement("td");
    timeCell.textContent = new Date(activity.time).toLocaleString("id-ID");

    const slotCell = document.createElement("td");
    slotCell.textContent = activity.slot;

    const descriptionCell = document.createElement("td");
    descriptionCell.textContent = activity.description;

    row.append(timeCell, slotCell, descriptionCell);
    table.appendChild(row);
  });
}

// ==========================================
// EKSPOR CSV & PDF
// ==========================================

function csvEscape(value) {
  const str = String(value ?? "");
  const safe = /^[\s]*[=+\-@]/.test(str) ? "'" + str : str;
  return '"' + safe.replace(/"/g, '""') + '"';
}

function downloadCsv(filename, rows) {
  const csv = rows.map(row => row.map(csvEscape).join(",")).join("\r\n");
  const blob = new Blob(["﻿", csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);

  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();

  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

document.getElementById("export-csv").addEventListener("click", () => {
  if (currentRole !== "admin") return;

  downloadCsv("riwayat-easy-park-lite.csv", [
    ["Waktu", "Slot", "Aktivitas"],
    ...getActivities().map(activity => [
      new Date(activity.time).toLocaleString("id-ID"),
      activity.slot,
      activity.description
    ])
  ]);
});

document.getElementById("export-analytics").addEventListener("click", () => {
  if (currentRole !== "admin") return;

  const sessions = getSessions().list;
  const hourly = hourlyAverage(sessions, chartRange);
  const daily = dailyOccupancy(sessions, chartRange);
  const rows = [[`Okupansi per jam (rata-rata ${chartRange} hari)`, ""], ["Jam", "Okupansi (%)"]];

  for (let h = CONFIG.OPEN_HOUR; h < CONFIG.CLOSE_HOUR; h++) {
    rows.push([formatHour(h), hourly[h].toFixed(1)]);
  }

  rows.push([], ["Okupansi per hari", ""], ["Tanggal", "Okupansi (%)"]);
  daily.forEach(item => {
    rows.push([
      new Date(item.date).toLocaleDateString("id-ID"),
      item.value === null ? "" : item.value.toFixed(1)
    ]);
  });

  downloadCsv("analitik-easy-park-lite.csv", rows);
});

document.getElementById("export-pdf").addEventListener("click", () => {
  document.getElementById("print-date").textContent =
    `Dicetak: ${new Date().toLocaleString("id-ID")}`;
  window.print();
});

// Grafik Chart.js perlu diukur ulang saat mode cetak.
window.addEventListener("beforeprint", () => {
  if (analyticsChart) analyticsChart.resize();
});

// ==========================================
// RENDER SEMUA KOMPONEN
// ==========================================

function renderAll() {
  checkExpiredReservation();

  updateStats();
  renderConnectionBadge();
  renderNotificationButton();
  renderPrediction();
  renderParking();
  renderReservation();
  renderManagement();
  renderActivities();
  renderAnalytics();
  checkAlmostFull();

  refreshIcons();
}

// ==========================================
// TIMER OTOMATIS
// ==========================================

setInterval(() => {
  if (checkExpiredReservation()) {
    renderAll();
    return;
  }

  if (!data.reservation) return;

  const countdown = document.getElementById("countdown");
  if (countdown) {
    countdown.textContent = formatCountdown(data.reservation.expiresAt - Date.now());
  }
}, 1000);

setInterval(simulateSensorTick, CONFIG.SIMULATION_INTERVAL);

// Sinkronisasi antar-tab browser (mode simulasi).
window.addEventListener("storage", event => {
  if (event.key === STORAGE_KEY) {
    data = loadData();
    renderAll();
  }
});

// ==========================================
// INISIALISASI APLIKASI
// ==========================================

if (Live.enabled) {
  Live.onChange(() => {
    syncFromLive();
    gatewaySyncReservations();
    renderAll();
  });
  Live.start();
}

let esp32WasOnline = false;
let esp32Signature = "";

Esp32.onChange(() => {
  // Catat & beri tahu saat koneksi alat berubah.
  if (Esp32.online !== esp32WasOnline) {
    esp32WasOnline = Esp32.online;
    gateway.sent = {};
    gateway.reserveSent = {};

    if (Esp32.online) {
      addActivity("-", `ESP32 terhubung (${Esp32.url})`);
      showToast("ESP32 terhubung.");
    } else if (Esp32.enabled) {
      addActivity("-", "Koneksi ESP32 terputus");
      showToast("Koneksi ESP32 terputus.", "warning");
    }
    saveData();
  }

  if (getMode() === "esp32") {
    syncFromEsp32();
  } else if (gatewayActive()) {
    gatewaySyncSensors();
    gatewaySyncReservations();
  }

  // Render penuh hanya jika status berubah; jarak cukup memperbarui denah.
  const signature = JSON.stringify([
    Esp32.online,
    data.slots.map(slot => slot.status),
    Object.entries(Esp32.readings).map(([id, r]) => id + r.status)
  ]);

  if (signature !== esp32Signature) {
    esp32Signature = signature;
    renderAll();
  } else {
    renderParking();
  }
});

Esp32.start();

wasAlmostFull = isAlmostFull(getStats());
updateRoleButtons();
navigate(window.location.hash.replace("#", "") || "dashboard");
