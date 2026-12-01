# Pesanan lengkap dari chat masuk ke Order

Begitu pelanggan menyebut jumlah per ukuran dalam alur order, pesanan itu otomatis tercatat di
`bot.orders` dan tampil di dashboard tab **Order**. Siapa pun yang lalu membalas (AI atau owner
lewat dashboard / WA), pesanannya tetap tercatat. Konfirmasi owner mengubah statusnya.

## Alurnya

1. **Pelanggan mengirim jumlah** (workflow utama, cabang samping *DB Catat Lead Order* ->
   *Siapkan Catat Order* -> *Pesanan Lengkap?* -> *DB Catat Order Chat*). Contoh yang dikenali:
   `S: 5 pcs / M: 3 pcs / L: 2 / XL: 10`, `S 5, M 3`, `5 pcs S, 3 M`, `uk 2XL - 4`,
   `10 pcs ukuran L`, atau total saja (`jadi 2 lusin ya`) bila pesan itu dalam alur order.
   Tidak dihitung: harga (`S, M : 65rb`, `L 70.000`), pertanyaan (`kalau 24 pcs berapa?`,
   `minimal order?`), dan satu ukuran saja di luar alur order.
   Bila pesan tidak memuat angka, jumlah dari `konteks_order` AI (mis. `jumlah: S5 M3`) dipakai.
   Order dicatat dengan status **baru**, baik balasan berikutnya dari AI maupun tiket ke owner.
2. **Owner membalas tiket** (dashboard atau WA owner; cabang samping *Hasil Tiket Selesai* ->
   *Siapkan Order dari Owner* -> *Catat Order Owner?* -> *DB Catat Order Owner*):
   - balasan yang mengonfirmasi ("akan kami proses ya orderannya", "pesanannya kami catat",
     "siap kami kerjakan", "lanjut produksi") membuat status order **dikonfirmasi**;
   - jumlah per ukuran di tiket atau di balasan owner ikut dicatat (bila belum tercatat);
   - penolakan ("maaf belum bisa diproses") dan pertanyaan balik ("mau diproses sekarang kak?") tidak.
3. **rpc `catat_order_chat`** (`db/001-schema.sql`):
   - nomor order `WA-YYMMDD-XXXXXX`, harga 0 (diisi owner nanti), nama item dari konteks order
     (produk, model, warna), mis. `jaket varsity cream (S)`; catatan berisi detail dan pesan terakhir;
   - satu order chat per pelanggan: order WA-... yang diubah dalam 3 hari terakhir diperbarui.
     Revisi per ukuran ("S jadi 6") hanya mengganti ukuran itu; ukuran lain tetap;
   - lead follow up pelanggan itu otomatis jadi "Sudah order".

Kedua cabang terpisah dari alur balasan; kalau gagal, balasan ke pelanggan dan owner tetap jalan.

## Memasang di server (setelah merge, dengan OK Joe)

```
git pull
make db-migrate FILE=db/001-schema.sql
make import            # backup semua workflow dulu, lalu impor
docker compose --env-file .env restart wa-dashboard
```

## Tes

- `node tests/order-chat.test.mjs` (snippet + sambungan workflow).
- SQL, manual di Postgres yang sudah memuat `db/001-schema.sql`:
  ```sql
  SELECT bot_api.catat_order_chat('6281200000009', 'Pelanggan', '[{"ukuran":"S","qty":5},{"ukuran":"M","qty":3}]', 'produk: kaos; warna: hitam', 'S: 5 pcs, M: 3 pcs', 'ai', false);
  SELECT bot_api.catat_order_chat('6281200000009', NULL, '[]', NULL, 'akan kami proses ya orderannya', 'owner', true); -- status dikonfirmasi
  SELECT bot_api.catat_order_chat('6281200000009', NULL, '[{"ukuran":"S","qty":6}]', NULL, 'S jadi 6', 'ai', false); -- M tetap 3
  ```
