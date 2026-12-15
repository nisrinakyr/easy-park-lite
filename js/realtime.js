// ==========================================
// EASY PARK LITE - KONEKSI REAL-TIME (FIREBASE)
// Dipakai hanya jika CONFIG.FIREBASE_DB_URL diisi.
// Memakai REST streaming (EventSource) bawaan Firebase,
// jadi tidak perlu SDK tambahan.
//
// Struktur database:
//   parking/sensors/<slot>   { occupied: bool, distance: cm, ts }   <- ditulis ESP32
//   parking/events/<push id> { slot, occupied, ts }                 <- ditulis ESP32
//   parking/nodes/<node>     { lastSeen, slots, rssi, ip }          <- ditulis ESP32
//   parking/reserved/<slot>  { expiresAt, code }                    <- ditulis web
// ==========================================

const Live = {
  enabled: Boolean(CONFIG.FIREBASE_DB_URL),
  connected: false,
  loaded: new Set(),
  sensors: {},
  reserved: {},
  nodes: {},
  events: {},
  listeners: [],

  url(path, query = "") {
    const base = CONFIG.FIREBASE_DB_URL.replace(/\/+$/, "");
    return `${base}/${path}.json${query}`;
  },

  onChange(callback) {
    this.listeners.push(callback);
  },

  notify() {
    this.listeners.forEach(callback => callback());
  },

  // Menerapkan event "put"/"patch" dari Firebase ke objek lokal.
  apply(target, payload, isPatch) {
    const parts = payload.path.split("/").filter(Boolean);

    if (parts.length === 0) {
      if (isPatch) {
        Object.assign(target, payload.data || {});
        Object.keys(target).forEach(key => {
          if (target[key] === null) delete target[key];
        });
      } else {
        Object.keys(target).forEach(key => delete target[key]);
        Object.assign(target, payload.data || {});
      }
      return;
    }

    let node = target;
    for (let i = 0; i < parts.length - 1; i++) {
      if (typeof node[parts[i]] !== "object" || node[parts[i]] === null) {
        node[parts[i]] = {};
      }
      node = node[parts[i]];
    }

    const last = parts[parts.length - 1];
    if (payload.data === null) {
      delete node[last];
    } else if (isPatch && typeof node[last] === "object") {
      Object.assign(node[last], payload.data);
    } else {
      node[last] = payload.data;
    }
  },

  stream(path, target, query = "") {
    const source = new EventSource(this.url(path, query));

    const handle = isPatch => event => {
      try {
        this.apply(target, JSON.parse(event.data), isPatch);
        this.connected = true;
        this.loaded.add(path);
        this.notify();
      } catch (error) {
        console.warn("Data stream tidak valid:", error);
      }
    };

    source.addEventListener("put", handle(false));
    source.addEventListener("patch", handle(true));
    source.addEventListener("cancel", () => {
      console.warn(`Akses ke ${path} ditolak. Cek database rules.`);
    });
    source.onerror = () => {
      // EventSource otomatis mencoba menyambung ulang.
      this.connected = false;
      this.notify();
    };
  },

  start() {
    if (!this.enabled) return;

    const since = Date.now() - 30 * DAY;
    this.stream("parking/sensors", this.sensors);
    this.stream("parking/reserved", this.reserved);
    this.stream("parking/nodes", this.nodes);
    this.stream(
      "parking/events",
      this.events,
      `?orderBy=${encodeURIComponent('"ts"')}&startAt=${since}`
    );

    // Cek status node offline secara berkala.
    setInterval(() => this.notify(), 15000);
  },

  async write(method, path, value) {
    const response = await fetch(this.url(path), {
      method: method,
      body: value === undefined ? undefined : JSON.stringify(value)
    });

    if (!response.ok) {
      throw new Error(`Firebase menolak permintaan (${response.status})`);
    }
  },

  setReserved(slotId, value) {
    return value
      ? this.write("PUT", `parking/reserved/${slotId}`, value)
      : this.write("DELETE", `parking/reserved/${slotId}`);
  },

  // Status akhir tiap slot: sensor > reservasi > kosong.
  slotStatus(slotId, now = Date.now()) {
    const sensor = this.sensors[slotId];
    if (!sensor) return "offline";
    if (sensor.occupied) return "terisi";

    const reservation = this.reserved[slotId];
    if (reservation && reservation.expiresAt > now) return "reservasi";

    return "kosong";
  },

  sortedEvents() {
    return Object.values(this.events)
      .filter(event => event && event.slot && typeof event.ts === "number")
      .sort((a, b) => a.ts - b.ts);
  },

  // Mengubah event masuk/keluar menjadi sesi parkir.
  sessions(now = Date.now()) {
    const open = {};
    const result = [];

    this.sortedEvents().forEach(event => {
      if (event.occupied) {
        open[event.slot] = event.ts;
      } else if (open[event.slot]) {
        result.push({ slot: event.slot, start: open[event.slot], end: event.ts });
        delete open[event.slot];
      }
    });

    Object.entries(open).forEach(([slot, start]) => {
      result.push({ slot: slot, start: start, end: now });
    });

    return result;
  },

  activities() {
    return this.sortedEvents()
      .slice(-100)
      .reverse()
      .map(event => ({
        time: new Date(event.ts).toISOString(),
        slot: event.slot,
        description: event.occupied
          ? "Sensor: kendaraan masuk"
          : "Sensor: kendaraan keluar"
      }));
  },

  nodeList(now = Date.now()) {
    return Object.entries(this.nodes).map(([id, node]) => ({
      id: id,
      slots: node.slots || "-",
      rssi: node.rssi,
      online:
        typeof node.lastSeen === "number" &&
        now - node.lastSeen < CONFIG.NODE_OFFLINE_SECONDS * 1000,
      lastSeen: node.lastSeen
    }));
  }
};
