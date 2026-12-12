# DistribuShop

Aplikasi E-Commerce Berbasis Database Terdistribusi
Menggunakan Horizontal Sharding dan Saga Pattern.

## Deskripsi Proyek

DistribuShop merupakan aplikasi web yang menerapkan
database terdistribusi menggunakan tiga node PostgreSQL.
Seluruh node dan backend dijalankan menggunakan Docker
Compose pada satu laptop melalui Ubuntu WSL 2.

## Teknologi

- Node.js 22
- Express.js
- PostgreSQL 16
- HTML, CSS, JavaScript
- Docker Engine
- Docker Compose
- Autocannon 9.0.0
- Ubuntu 22.04 WSL 2

## Fitur Utama

- Monitoring status database.
- Horizontal sharding pada tiga node PostgreSQL.
- Replikasi statis tabel kategori.
- Single shard query.
- Scatter-gather query.
- Agregasi lintas shard.
- Transaksi lintas shard menggunakan Saga Pattern.
- Kompensasi transaksi gagal.
- Retry transaksi menggunakan Saga ID yang sama.
- Pengujian kegagalan node.
- Benchmark konfigurasi 1, 2, dan 3 shard.

## Arsitektur Sistem

Browser
    |
Backend Node.js (Port 3000)
    |
Shard Router
    |
    +-- Shard 1 (PostgreSQL)
    +-- Shard 2 (PostgreSQL)
    +-- Shard 3 (PostgreSQL)

## Strategi Fragmentasi dan Alokasi

Rumus penentuan shard:

    Shard = (ID mod jumlah shard) + 1

| Tabel | Strategi | Shard Key |
|---|---|---|
| customers | Horizontal sharding | customer_id |
| products | Horizontal sharding | product_id |
| orders | Horizontal sharding | customer_id |
| order_items | Horizontal sharding | customer_id |
| categories | Replikasi statis | - |
| saga_transactions | Horizontal sharding | customer_id |
| stock_reservations | Horizontal sharding | product_id |

Tabel kategori disalin pada seluruh shard karena
berukuran kecil dan digunakan untuk local join.

## Distribusi Data Awal

| Tabel | Total Data | Per Shard |
|---|---:|---:|
| Customers | 9000 | 3000 |
| Products | 3000 | 1000 |
| Orders | 6000 | 2000 |
| Order Items | 12000 | 4000 |
| Categories | 10 kategori unik | 10 |

## Persyaratan

- Docker Engine
- Docker Compose v2
- Git
- Bash, curl, dan Python 3 untuk benchmark

Node.js tidak perlu diinstal secara native karena
backend dijalankan di dalam container Docker.

## Cara Menjalankan Aplikasi

Clone repository, lalu masuk ke folder proyek.

Jalankan container:

```bash
docker compose up -d --build
```

Periksa status container:

```bash
docker compose ps
```

Pastikan ketiga database berstatus ONLINE:

```bash
curl http://localhost:3000/health
```

Masukkan data dummy:

```bash
docker compose exec -T backend node backend/seed.js
```

Buka browser:

http://localhost:3000

## API Endpoints

| Method | Endpoint | Fungsi |
|---|---|---|
| GET | /health | Monitoring database |
| GET | /customers/:id | Single shard query |
| GET | /customers | Scatter-gather customers |
| GET | /products | Scatter-gather products |
| GET | /analytics/orders | Agregasi lintas shard |
| POST | /orders | Transaksi Saga |
| GET | /sagas/:customerId/:sagaId | Status Saga |
| POST | /sagas/:customerId/:sagaId/retry | Pemulihan Saga |

## Contoh Transaksi Saga

Customer 7 pada Shard 2 membeli Product 8 pada Shard 3.

```bash
SAGA_ID=$(cat /proc/sys/kernel/random/uuid)

curl -X POST http://localhost:3000/orders \
-H "Content-Type: application/json" \
-d "{\"saga_id\":\"$SAGA_ID\",\"customer_id\":7,\"product_id\":8,\"quantity\":2,\"simulate_failure\":false}"
```

Gunakan simulate_failure bernilai true untuk menguji
kegagalan setelah reservasi dan kompensasi stok.
Gunakan UUID baru untuk setiap transaksi baru.

## Pengujian Kegagalan Node

Matikan Shard 3:

```bash
docker compose stop shard3
```

Uji single shard query:

```bash
curl -i http://localhost:3000/customers/7
curl -i http://localhost:3000/customers/8
```

Customer 7 tetap dapat diakses dengan HTTP 200,
sedangkan Customer 8 menghasilkan HTTP 503.

Scatter-gather dan agregasi menolak memberikan
hasil yang tidak lengkap.

Hidupkan kembali node:

```bash
docker compose start shard3
```

## Benchmark Autocannon

Benchmark menggunakan 20 koneksi simultan selama
15 detik untuk setiap endpoint.

Endpoint yang diuji:

- /customers/7
- /customers
- /products

Konfigurasi yang dibandingkan:

- 1 shard
- 2 shard
- 3 shard

Jalankan benchmark otomatis:

```bash
bash benchmark/run.sh
```

Benchmark menggunakan database terpisah dari aplikasi
utama. Hasil pengujian disimpan pada folder benchmark
dalam format JSON dan CSV.

Selama benchmark, aplikasi utama dihentikan sementara.

## Lingkungan Pengujian

- Intel Core i7-7600U @ 2.80 GHz
- 2 physical cores dan 4 logical processors
- RAM laptop 8 GB
- RAM WSL 3.7 GiB
- Windows 11 Pro 22H2
- Ubuntu 22.04 WSL 2

## Ringkasan Hasil Benchmark

Single shard query memperoleh throughput tertinggi
pada konfigurasi dua shard, yaitu 1085.34 requests/sec.

Scatter-gather customers memperoleh throughput
tertinggi pada satu shard, yaitu 38.74 requests/sec.

Scatter-gather products memperoleh throughput
tertinggi pada dua shard, yaitu 73.27 requests/sec.

Latensi p99 products terendah terdapat pada tiga
shard, yaitu 322 ms.

Seluruh pengujian mencatat nol connection error
dan nol timeout Autocannon. Terdapat satu respons
HTTP 503 pada pengujian customers dengan tiga shard.

## Analisis CAP dan PACELC

Sistem mengutamakan kelengkapan hasil pada query
scatter-gather dan agregasi lintas shard.

Single shard query tetap tersedia ketika shard
tujuannya aktif.

Saga menggunakan transaksi lokal dan kompensasi
untuk mencapai konsistensi akhir.

Pada kondisi normal, query lintas shard membutuhkan
komunikasi dan penggabungan data yang dapat
menambah latensi.

## Batasan Sistem

- Seluruh node dijalankan pada satu laptop.
- Tidak tersedia failover otomatis untuk data shard.
- Replikasi kategori bersifat statis.
- Pemulihan Saga menggunakan retry manual.
- Tidak menjamin snapshot atomik lintas shard.
- Benchmark dilakukan satu kali per skenario.
- Pengujian kegagalan menggunakan penghentian container.
- Aplikasi ditujukan untuk demonstrasi akademik.
- Kredensial database hanya untuk pengembangan lokal.
- Aplikasi belum memiliki autentikasi pengguna.

## Menghentikan Aplikasi

```bash
docker compose stop
```

Data tetap tersimpan pada Docker volume.

## Kesimpulan

DistribuShop berhasil menerapkan horizontal sharding,
scatter-gather query, agregasi lintas shard, transaksi
Saga, penanganan kegagalan node, dan benchmark
database terdistribusi menggunakan Docker Compose.
