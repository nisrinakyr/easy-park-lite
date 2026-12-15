// ==========================================
// EASY PARK LITE - ANALITIK
// Menghitung okupansi per jam/hari/minggu, jam sibuk,
// durasi rata-rata, dan prediksi dari data historis.
// Sesuai slide: cukup rata-rata sederhana, tanpa machine learning.
// ==========================================

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// ------------------------------------------
// DATA HISTORIS SIMULASI
// Dibuat dengan seed tetap supaya angka sama setiap kali dibuka
// pada hari yang sama (tidak berubah-ubah saat presentasi).
// ------------------------------------------

function mulberry32(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function startOfDay(time) {
  const date = new Date(time);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

// Peluang kendaraan datang per 10 menit untuk satu slot kosong.
// Pola khas ruko/klinik: ramai pagi, puncak makan siang, ramai sore.
const ARRIVAL_PROFILE = {
  6: 0.05, 7: 0.14, 8: 0.2, 9: 0.16, 10: 0.14, 11: 0.24,
  12: 0.55, 13: 0.4, 14: 0.15, 15: 0.13, 16: 0.18,
  17: 0.3, 18: 0.34, 19: 0.22, 20: 0.12, 21: 0.06
};

function generateHistory(days = 30, now = Date.now()) {
  const sessions = [];
  const today = startOfDay(now);
  const random = mulberry32(Math.floor(today / DAY));

  for (let d = days; d >= 1; d--) {
    const dayStart = today - d * DAY;
    const weekday = new Date(dayStart).getDay();
    const dayFactor =
      weekday === 0 ? 0.55 : weekday === 6 ? 0.8 : 1;

    CONFIG.SLOTS.forEach(slot => {
      let t = dayStart + CONFIG.OPEN_HOUR * HOUR;
      const close = dayStart + CONFIG.CLOSE_HOUR * HOUR;

      while (t < close) {
        const hour = new Date(t).getHours();
        const p = (ARRIVAL_PROFILE[hour] || 0) * dayFactor;

        if (random() < p) {
          // Durasi 15-150 menit, lebih panjang saat jam makan siang.
          const base = hour >= 11 && hour <= 13 ? 55 : 40;
          const minutes = Math.round(
            15 + base * (0.4 + random() * 1.6)
          );
          const end = Math.min(t + minutes * 60000, close);

          sessions.push({ slot: slot, start: t, end: end });
          // Jeda singkat sebelum kendaraan berikutnya masuk.
          t = end + (5 + Math.floor(random() * 20)) * 60000;
        } else {
          t += 10 * 60000;
        }
      }
    });
  }

  return sessions;
}

// ------------------------------------------
// AGREGASI
// ------------------------------------------

// Mengubah daftar sesi parkir menjadi menit terisi per (hari, jam).
function bucketMinutes(sessions, from, to) {
  const buckets = new Map();

  sessions.forEach(session => {
    let start = Math.max(session.start, from);
    const end = Math.min(session.end, to);

    while (start < end) {
      // Kunci bucket = awal jam (waktu lokal).
      const date = new Date(start);
      date.setMinutes(0, 0, 0);
      const key = date.getTime();
      const bucketEnd = Math.min(key + HOUR, end);

      buckets.set(
        key,
        (buckets.get(key) || 0) + (bucketEnd - start) / 60000
      );
      start = bucketEnd;
    }
  });

  return buckets;
}

function percent(minutes, slotCount) {
  return Math.min(100, (minutes / (60 * slotCount)) * 100);
}

// Rata-rata okupansi tiap jam (0-23) selama `days` hari terakhir.
function hourlyAverage(sessions, days, now = Date.now(), filter) {
  const today = startOfDay(now);
  const from = today - days * DAY;
  const buckets = bucketMinutes(sessions, from, today);
  const slotCount = CONFIG.SLOTS.length;
  const sums = new Array(24).fill(0);
  const counts = new Array(24).fill(0);

  for (let d = days; d >= 1; d--) {
    const dayStart = today - d * DAY;
    if (filter && !filter(new Date(dayStart))) continue;

    for (let h = 0; h < 24; h++) {
      const date = new Date(dayStart);
      date.setHours(h, 0, 0, 0);
      sums[h] += percent(buckets.get(date.getTime()) || 0, slotCount);
      counts[h] += 1;
    }
  }

  return sums.map((sum, h) => (counts[h] ? sum / counts[h] : 0));
}

// Okupansi rata-rata per hari (hanya jam operasional).
function dailyOccupancy(sessions, days, now = Date.now()) {
  const today = startOfDay(now);
  const result = [];

  for (let d = days - 1; d >= 0; d--) {
    const dayStart = today - d * DAY;
    const open = new Date(dayStart);
    open.setHours(CONFIG.OPEN_HOUR, 0, 0, 0);
    const close = new Date(dayStart);
    close.setHours(CONFIG.CLOSE_HOUR, 0, 0, 0);

    // Untuk hari ini, hitung hanya sampai jam sekarang.
    const end = Math.min(close.getTime(), now);
    if (end <= open.getTime()) {
      result.push({ date: dayStart, value: null });
      continue;
    }

    let minutes = 0;
    sessions.forEach(s => {
      const a = Math.max(s.start, open.getTime());
      const b = Math.min(s.end, end);
      if (b > a) minutes += (b - a) / 60000;
    });

    const capacity =
      ((end - open.getTime()) / 60000) * CONFIG.SLOTS.length;
    result.push({ date: dayStart, value: (minutes / capacity) * 100 });
  }

  return result;
}

function weeklyOccupancy(sessions, weeks, now = Date.now()) {
  const daily = dailyOccupancy(sessions, weeks * 7, now);
  const result = [];

  for (let w = 0; w < weeks; w++) {
    const chunk = daily
      .slice(w * 7, w * 7 + 7)
      .filter(item => item.value !== null);
    const avg = chunk.length
      ? chunk.reduce((a, b) => a + b.value, 0) / chunk.length
      : 0;
    result.push({ start: daily[w * 7].date, value: avg });
  }

  return result;
}

// Mencari rentang jam tersibuk (jam berturut-turut di sekitar puncak).
function findPeakRange(hourly) {
  let peak = CONFIG.OPEN_HOUR;
  for (let h = CONFIG.OPEN_HOUR; h < CONFIG.CLOSE_HOUR; h++) {
    if (hourly[h] > hourly[peak]) peak = h;
  }

  let start = peak;
  let end = peak;
  const limit = hourly[peak] * 0.85;
  while (start - 1 >= CONFIG.OPEN_HOUR && hourly[start - 1] >= limit) start--;
  while (end + 1 < CONFIG.CLOSE_HOUR && hourly[end + 1] >= limit) end++;

  return { start: start, end: end + 1, value: hourly[peak] };
}

function findQuietRange(hourly) {
  let quiet = CONFIG.OPEN_HOUR + 1;
  // Abaikan jam buka & jam terakhir (wajar sepi).
  for (let h = CONFIG.OPEN_HOUR + 1; h < CONFIG.CLOSE_HOUR - 1; h++) {
    if (hourly[h] < hourly[quiet]) quiet = h;
  }
  return { start: quiet, end: quiet + 1, value: hourly[quiet] };
}

function averageDuration(sessions, from, to) {
  const list = sessions.filter(s => s.start >= from && s.start < to);
  if (!list.length) return { minutes: 0, count: 0 };

  const total = list.reduce((sum, s) => sum + (s.end - s.start), 0);
  return { minutes: total / list.length / 60000, count: list.length };
}

function formatHour(hour) {
  return `${String(hour).padStart(2, "0")}.00`;
}

function formatDuration(minutes) {
  const rounded = Math.round(minutes);
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  return h ? `${h} jam ${m} mnt` : `${m} mnt`;
}

// Prediksi sederhana: rata-rata okupansi jam tertentu
// pada hari sejenis (hari kerja / akhir pekan) 4 minggu terakhir.
function predictForToday(sessions, now = Date.now()) {
  const day = new Date(now).getDay();
  const weekend = day === 0 || day === 6;
  const sameType = date => {
    const d = date.getDay();
    return weekend ? d === 0 || d === 6 : d >= 1 && d <= 5;
  };

  const hourly = hourlyAverage(sessions, 28, now, sameType);
  const peak = findPeakRange(hourly);
  const nextHour = (new Date(now).getHours() + 1) % 24;

  return {
    hourly: hourly,
    peak: peak,
    nextHour: nextHour,
    nextHourValue: hourly[nextHour],
    dayType: weekend ? "akhir pekan" : "hari kerja"
  };
}
