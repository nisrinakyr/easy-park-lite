"""
Easy Park Lite - Simulator Sensor (pengganti ESP32 untuk uji coba)

Mengirim data persis seperti firmware ESP32 ke Firebase Realtime Database,
jadi dashboard mode Live bisa dites tanpa perangkat keras.

Pemakaian:
    python tools/sensor_simulator.py https://NAMA-PROJECT-default-rtdb.asia-southeast1.firebasedatabase.app
    python tools/sensor_simulator.py <URL> --history 14   # isi riwayat 14 hari dulu

Hanya memakai library bawaan Python (tanpa pip install).
"""

import argparse
import json
import random
import time
import urllib.request
from datetime import datetime, timedelta

SLOTS = ["A01", "A02", "A03", "B01", "B02", "B03"]
NODES = {"node-1": SLOTS[:3], "node-2": SLOTS[3:]}
THRESHOLD_CM = 100

# Peluang kendaraan datang per jam (pola sama dengan dashboard).
ARRIVAL = {6: .05, 7: .14, 8: .2, 9: .16, 10: .14, 11: .24, 12: .55, 13: .4,
           14: .15, 15: .13, 16: .18, 17: .3, 18: .34, 19: .22, 20: .12, 21: .06}


def request(base, path, method="GET", body=None, query=""):
    url = f"{base.rstrip('/')}/{path}.json{query}"
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=10) as response:
        return json.loads(response.read() or b"null")


def send_event(base, slot, occupied, ts=None):
    stamp = ts if ts is not None else {".sv": "timestamp"}
    request(base, "parking/events", "POST", {"slot": slot, "occupied": occupied, "ts": stamp})


def send_sensor(base, slot, occupied):
    distance = random.randint(20, 80) if occupied else random.randint(180, 300)
    request(base, f"parking/sensors/{slot}", "PUT", {
        "occupied": occupied,
        "distance": distance,
        "ts": {".sv": "timestamp"},
    })


def heartbeat(base):
    for node, slots in NODES.items():
        request(base, f"parking/nodes/{node}", "PUT", {
            "lastSeen": {".sv": "timestamp"},
            "slots": ", ".join(slots),
            "rssi": random.randint(-75, -50),
            "ip": "simulator",
        })


def fill_history(base, days):
    """Membuat riwayat masuk/keluar beberapa hari ke belakang (dikirim sekaligus)."""
    print(f"Mengisi riwayat {days} hari...")
    events = {}
    today = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
    for d in range(days, 0, -1):
        day = today - timedelta(days=d)
        factor = 0.55 if day.weekday() == 6 else 0.8 if day.weekday() == 5 else 1
        for slot in SLOTS:
            t = day.replace(hour=6)
            close = day.replace(hour=22)
            while t < close:
                if random.random() < ARRIVAL.get(t.hour, 0) * factor:
                    minutes = int(15 + (55 if 11 <= t.hour <= 13 else 40) * (0.4 + random.random() * 1.6))
                    end = min(t + timedelta(minutes=minutes), close)
                    for when, occ in ((t, True), (end, False)):
                        key = f"h{int(when.timestamp())}{slot}{int(occ)}"
                        events[key] = {"slot": slot, "occupied": occ, "ts": int(when.timestamp() * 1000)}
                    t = end + timedelta(minutes=random.randint(5, 25))
                else:
                    t += timedelta(minutes=10)
    request(base, "parking/events", "PATCH", events)
    print(f"  {len(events)} event terkirim.")


def main():
    parser = argparse.ArgumentParser(description="Simulator sensor Easy Park Lite")
    parser.add_argument("url", help="URL Firebase Realtime Database")
    parser.add_argument("--history", type=int, default=0, help="isi riwayat N hari")
    parser.add_argument("--interval", type=float, default=4, help="detik per perubahan")
    args = parser.parse_args()

    if args.history:
        fill_history(args.url, args.history)

    state = {slot: False for slot in SLOTS}
    for slot in SLOTS:
        send_sensor(args.url, slot, False)
    heartbeat(args.url)
    print("Simulator berjalan. Tekan Ctrl+C untuk berhenti.")

    last_beat = time.time()
    while True:
        time.sleep(args.interval)
        reserved = request(args.url, "parking/reserved") or {}
        slot = random.choice(SLOTS)
        hour = datetime.now().hour

        # Slot yang direservasi akan "didatangi" pemesannya dengan peluang 30%.
        if not state[slot] and (slot in reserved and random.random() < 0.3
                                or slot not in reserved and random.random() < 0.25 + ARRIVAL.get(hour, .05)):
            state[slot] = True
        elif state[slot] and random.random() < 0.35:
            state[slot] = False
        else:
            continue

        send_sensor(args.url, slot, state[slot])
        send_event(args.url, slot, state[slot])
        print(f"{datetime.now():%H:%M:%S}  {slot} -> {'TERISI' if state[slot] else 'KOSONG'}")

        if time.time() - last_beat > 30:
            heartbeat(args.url)
            last_beat = time.time()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nSimulator dihentikan.")
