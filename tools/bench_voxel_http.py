#!/usr/bin/env python3
"""Times the voxel answers of a running server, as the 3D scene asks for them.

Usage: tools/bench_voxel_http.py <base url> <session key> <entry> [--n 20] [--buckets 32]
For example (docs/measurements.md, "3D scene, 5 h synthetic"):
  tools/bench_voxel_http.py http://127.0.0.1:8080 <key> r3v_voxels_recording

Every line is one kind of request, from the start of the request to the last byte of the body:
  state_whole      the whole map at level 1, zstd compressed
  state_crop       level 0 in a 12 m box at the centre of the map, zstd compressed
  probe            one voxel near the centre of the map
  time_picture     one picture of the colours by time first seen: a request per stretch of the
                   recording (--buckets), two at a time; of about 4 of these times
The times are spread over the last 45 percent of the session, when the map is large.
"""

import argparse
import json
import statistics
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

EDGE_M = 12.0
REQUESTS = 2


def get(url):
    request = urllib.request.Request(url, headers={"Accept-Encoding": "zstd"})
    with urllib.request.urlopen(request, timeout=600) as answer:
        return answer.read()


def load():
    with open("/proc/loadavg", encoding="ascii") as f:
        return " ".join(f.read().split()[:3])


def measure(name, items, work):
    before = load()
    ms = []
    size = 0
    for item in items:
        start = time.monotonic()
        size = max(size, work(item))
        ms.append((time.monotonic() - start) * 1e3)
    ms.sort()
    p95 = ms[-(-len(ms) * 95 // 100) - 1]
    print(json.dumps({
        "test": name, "n": len(ms), "p50_ms": round(statistics.median(ms)), "p95_ms": round(p95),
        "max_ms": round(ms[-1]), "max_bytes": size, "load": f"{before} -> {load()}",
    }), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("base")
    parser.add_argument("key")
    parser.add_argument("entry")
    parser.add_argument("--n", type=int, default=20)
    parser.add_argument("--buckets", type=int, default=32)
    args = parser.parse_args()
    quoted = [urllib.parse.quote(part, safe="") for part in (args.key, args.entry)]
    api = f"{args.base}/api/v1/sessions/{quoted[0]}/voxels/{quoted[1]}"

    info = json.loads(get(f"{api}/info"))
    segment = info["segments"][-1]
    t0, t1 = segment["t0_ns"], segment["t1_ns"]
    times = [t0 + (t1 - t0) * (55 * args.n + 45 * i) // (100 * args.n) for i in range(args.n)]
    low, high = info["extent"]["min"], info["extent"]["max"]
    centre = [(a + b) / 2 for a, b in zip(low, high)]
    box = ",".join(str(c + side * EDGE_M / 2) for side in (-1, 1) for c in centre)
    at = "&".join(f"{axis}={c}" for axis, c in zip("xyz", centre))

    seconds = (t1 - t0) // 10**9 + 1
    edges = [i * seconds // args.buckets for i in range(args.buckets + 1)]

    def picture(t):
        ranges = [(a, b) for a, b in zip(edges, edges[1:]) if a <= (t - t0) / 1e9]
        urls = [f"{api}/state?t={t}&lod=1&seen_from={a}&seen_to={b}" for a, b in ranges]
        with ThreadPoolExecutor(REQUESTS) as pool:
            return sum(len(body) for body in pool.map(get, urls))

    measure("state_whole", times, lambda t: len(get(f"{api}/state?t={t}&lod=1")))
    measure("state_crop", times, lambda t: len(get(f"{api}/state?t={t}&lod=0&crop={box}")))
    measure("probe", times, lambda t: len(get(f"{api}/probe?t={t}&{at}")))
    measure(f"time_picture_{args.buckets}", times[:: max(1, args.n // 4)], picture)


if __name__ == "__main__":
    main()
