#!/usr/bin/env bash

set -euo pipefail

cd "$(dirname "$0")/.."

STAMP=$(date +%Y%m%d%H%M%S)
OUT="benchmark/run-$STAMP"
mkdir -p "$OUT"

ACTIVE=""

# Mengembalikan aplikasi utama setelah benchmark
cleanup() {
    if [ -n "$ACTIVE" ]; then
        docker compose -p "$ACTIVE" down || true
    fi

    echo "Menghidupkan kembali aplikasi utama..."
    docker compose start
}

trap cleanup EXIT

# Menjalankan Autocannon melalui Docker
autocannon() {
    docker run --rm --network host \
        -v distribushop-bench-npm:/root/.npm \
        node:22-alpine \
        npx --yes autocannon@9.0.0 "$@"
}

echo "Menyiapkan Autocannon..."
autocannon --version

echo "Menghentikan aplikasi utama sementara..."
docker compose stop

for N in 1 2 3; do

    ACTIVE="distribubench-$N-$STAMP"
    export SHARD_COUNT="$N"

    echo ""
    echo "===================================="
    echo "BENCHMARK KONFIGURASI $N SHARD"
    echo "===================================="

    SERVICES=()

    for ((i=1; i<=N; i++)); do
        SERVICES+=("shard$i")
    done

    docker compose -p "$ACTIVE" up -d --build \
        "${SERVICES[@]}" backend

    # Menunggu seluruh shard siap
    READY=0

    for ((attempt=1; attempt<=60; attempt++)); do
        if curl -fsS --max-time 10 \
            http://localhost:3000/health \
            2>/dev/null | python3 -c '
import json, sys
d = json.load(sys.stdin)
n = int(sys.argv[1])
assert d["shard_count"] == n
assert len(d["database_status"]) == n
assert all(x["status"] == "ONLINE"
           for x in d["database_status"])
' "$N" 2>/dev/null; then
            READY=1
            break
        fi

        sleep 2
    done

    if [ "$READY" -ne 1 ]; then
        echo "Database belum siap."
        exit 1
    fi

    echo "Memasukkan data dummy..."

    docker compose -p "$ACTIVE" exec -T \
        backend node backend/seed.js

    # Memastikan jumlah data sama
    curl -fsS http://localhost:3000/customers |
        python3 -c '
import json, sys
d = json.load(sys.stdin)
assert d["total"] == 9000
print("Customers:", d["total"])
'

    curl -fsS http://localhost:3000/products |
        python3 -c '
import json, sys
d = json.load(sys.stdin)
assert d["total"] == 3000
print("Products:", d["total"])
'

    for ENDPOINT in customers/7 customers products; do

        NAME=${ENDPOINT//\//_}

        echo ""
        echo "Warm-up: /$ENDPOINT"

        autocannon -c 20 -d 3 \
            "http://localhost:3000/$ENDPOINT" \
            > /dev/null 2>&1

        echo "Benchmark: $N shard /$ENDPOINT"

        autocannon -c 20 -d 15 -j \
            "http://localhost:3000/$ENDPOINT" \
            > "$OUT/${N}_${NAME}.json"

        sleep 3

    done

    docker compose -p "$ACTIVE" down
    ACTIVE=""

done

unset SHARD_COUNT

# Mengubah hasil JSON menjadi CSV
python3 - "$OUT" <<'PY'
import json
import csv
import sys
from pathlib import Path

folder = Path(sys.argv[1])

with open(folder / "results.csv", "w",
          newline="") as f:

    writer = csv.writer(f)

    writer.writerow([
        "shard_count",
        "endpoint",
        "requests_per_sec",
        "avg_latency_ms",
        "p99_latency_ms",
        "errors",
        "timeouts",
        "non_2xx"
    ])

    for n in (1, 2, 3):
        for endpoint in (
            "customers/7",
            "customers",
            "products"
        ):

            name = endpoint.replace("/", "_")
            file = folder / f"{n}_{name}.json"

            d = json.loads(file.read_text())

            writer.writerow([
                n,
                "/" + endpoint,
                d["requests"]["average"],
                d["latency"]["average"],
                d["latency"]["p99"],
                d["errors"],
                d["timeouts"],
                d["non2xx"]
            ])

print("\nBENCHMARK SELESAI")
print("Hasil:", folder / "results.csv")
print()
print((folder / "results.csv").read_text())
PY
