# ALTAMA — PT ALTAMA GLOBAL SEJAHTERA

Demo akademik e-commerce dealer AC berbasis database terdistribusi. Katalog, SKU, harga, stok, identitas visual, dan transaksi merupakan simulasi; bukan penawaran atau informasi resmi perusahaan/merek.

## Menjalankan aplikasi

Dari Ubuntu WSL 2 dengan Docker Engine dan Compose v2:

```bash
docker compose up -d --build
curl http://localhost:3000/health
# Setelah ketiga shard ONLINE:
docker compose exec -T backend node backend/seed.js
```

Buka http://localhost:3000 untuk toko dan http://localhost:3000/#admin untuk dashboard demo. Tidak ada autentikasi maupun pembayaran nyata. Keranjang dapat menyimpan beberapa produk; checkout memproses satu jenis produk per Saga. Retry menggunakan UUID yang sama. Dashboard menyediakan simulasi kegagalan. Data dummy: 9.000 pelanggan, 3.000 SKU AC, 6.000 pesanan awal, 12.000 detail, 10 kategori per shard. Seed idempotent untuk data baru dengan konfigurasi shard tetap; jangan mengubah SHARD_COUNT pada volume yang sudah diisi.

## Arsitektur dan fragmentasi

Browser → Express/Node.js 22 (port 3000) → router → PostgreSQL 16 shard1, shard2, shard3. Rumus `(ID % jumlah_shard) + 1`. Customers, orders, order_items, saga_transactions menggunakan customer_id; products dan stock_reservations menggunakan product_id. Categories direplikasi statis untuk local join. Tiap node memiliki volume independen. Tidak tersedia failover data shard.

## API dan pengujian

- GET `/health`, `/customers/7` (single shard), `/customers`, `/products` (scatter-gather), `/analytics/orders` (agregasi).
- POST `/orders` dengan JSON `{"customer_id":7,"product_id":8,"quantity":2,"simulate_failure":false,"saga_id":"UUID-unik"}`. Gunakan UUID aktual dari `cat /proc/sys/kernel/random/uuid`. Customer 7 dan Product 8 berada di shard 2 dan 3 pada konfigurasi 3 shard.
- GET `/sagas/:customerId/:sagaId` dan POST `/sagas/:customerId/:sagaId/retry`. Retry manual, tidak otomatis. Simulasi kegagalan menggunakan `simulate_failure:true` dengan UUID baru.
- `docker compose stop shard3` untuk simulasi gangguan. Customer 7 tetap dapat diakses; Customer 8 dan query global mengembalikan 503. Pulihkan dengan `docker compose start shard3`, cek health dan retry Saga bila diperlukan.
- `bash benchmark/run.sh` menggunakan 20 koneksi, 15 detik, dan warm-up 3 detik per endpoint, pada 1, 2, 3 shard. Script memakai volume terpisah dan menghentikan aplikasi utama sementara. Hasil `benchmark/run-*` sebelum upgrade adalah benchmark DistribuShop lama, bukan hasil ALTAMA; jalankan ulang benchmark setelah upgrade dan catat hasil baru.

## CAP/PACELC dan batasan

Query global menolak hasil parsial; akses langsung tersedia jika shard tujuan aktif. Tidak ada jaminan snapshot global atomik. Saga menggunakan transaksi lokal dan kompensasi, dengan pemulihan manual. Ketika normal, query lintas shard menambah koordinasi dan latensi. Penghentian container merupakan simulasi kegagalan node, bukan bukti formal CAP. Seluruh node berbagi satu laptop. Kredensial hanya untuk demo lokal. Data lama DistribuShop berada pada proyek Compose `distributed-ecommerce`; ALTAMA memakai proyek `altama-ac` dan volume berbeda. Jangan menjalankan keduanya bersamaan karena port sama. `docker compose stop` menghentikan aplikasi tanpa menghapus volume.

## Hasil Benchmark ALTAMA

Pengujian dilakukan pada 13 Desember 2026 menggunakan
Autocannon 9.0.0 dengan 20 koneksi simultan selama
15 detik per skenario dan warm-up 3 detik.

| Shard | Endpoint | Req/sec | Avg latency (ms) | p99 (ms) |
|---|---|---:|---:|---:|
| 1 | /customers/7 | 1159.74 | 16.74 | 44 |
| 1 | /customers | 45.60 | 432.47 | 582 |
| 1 | /products | 84.07 | 235.80 | 281 |
| 2 | /customers/7 | 1076.47 | 18.06 | 62 |
| 2 | /customers | 37.67 | 523.68 | 1262 |
| 2 | /products | 77.07 | 257.15 | 331 |
| 3 | /customers/7 | 1310.80 | 14.74 | 27 |
| 3 | /customers | 38.47 | 509.26 | 849 |
| 3 | /products | 76.14 | 260.26 | 391 |

Seluruh skenario menghasilkan 0 connection error
dan 0 timeout. Pada endpoint /customers dengan tiga
shard terdapat 576 respons HTTP 200 dan satu HTTP 503,
dengan tingkat keberhasilan 99,83%.

Hasil benchmark ALTAMA:
[Results CSV](benchmark/run-20261213003956/results.csv)

### Lingkungan Pengujian

- Intel Core i7-7600U @ 2.80 GHz
- 2 physical cores dan 4 logical processors
- RAM laptop 8 GB
- RAM WSL 3.7 GiB
- Windows 11 Pro 22H2
- Ubuntu 22.04 WSL 2
- Docker Engine 29.1.3
- Docker Compose 2.40.3
- PostgreSQL 16
- Node.js 22

## Hasil Pengujian Saga

Customer 7 pada Shard 2 membeli dua unit Panasonic
Split Inverter 0.5 PK (AGS-0002) pada Shard 3.

Harga satuan Rp4.640.000 dan total transaksi
Rp9.280.000.

| Skenario | Status | Stok akhir |
|---|---|---:|
| Transaksi berhasil | COMPLETED | 98 |
| Simulasi kegagalan | CANCELLED | 98 |
| Idempotensi | COMPLETED | 98 |
| Node offline | COMPENSATION_PENDING | - |
| Pemulihan Saga | CANCELLED | 98 |

## Hasil Pengujian Kegagalan Node

| Endpoint | Shard 3 offline |
|---|---|
| /customers/7 | HTTP 200 |
| /customers/8 | HTTP 503 |
| /customers | HTTP 503 |
| /products | HTTP 503 |
| /analytics/orders | HTTP 503 |

## Kesimpulan

Aplikasi ALTAMA berhasil menerapkan tiga shard
PostgreSQL, fragmentasi horizontal, replikasi statis,
scatter-gather query, agregasi lintas shard, transaksi
Saga, kompensasi, idempotensi, dan pemulihan kegagalan.

Konfigurasi tiga shard menghasilkan performa terbaik
pada single shard query, sedangkan satu shard lebih
cepat pada kedua endpoint pengambilan data global
dalam benchmark ini.

Pengujian dilakukan satu kali per skenario pada satu
laptop sehingga hasilnya tidak dapat digeneralisasi
untuk seluruh lingkungan database terdistribusi.
