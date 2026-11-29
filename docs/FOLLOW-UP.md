# Follow up order yang terhenti

Pelanggan yang sudah bilang mau order tetapi percakapannya berhenti dicatat, ditampilkan di
dashboard, dan di-follow up otomatis dengan pesan yang ditulis AI.

## Alurnya

1. **Catat lead** (workflow utama, node *Siapkan Catat Lead* -> *DB Catat Lead Order*).
   Setiap pesan pelanggan yang sudah diputuskan AI dikirim ke `rpc/track_lead`:
   - pesan dengan niat order ("mau order kaos", "bisa bikin jaket 30 pcs?", opsi alur order,
     atau AI mengisi `konteks_order`) membuat lead di `bot.order_leads`;
   - pelanggan yang sudah punya lead aktif: chat terakhir pelanggan dan balasan bot ikut dicatat,
     dan lead kembali "Belum di-follow up" (jam diam mulai dari nol).
   Cabang ini terpisah dari alur balasan; kalau gagal, balasan ke pelanggan tetap jalan.
2. **Dashboard, tab Follow up** (`/wa/`, tab "Follow up"):
   - *Belum di-follow up*: lead aktif, urut dari yang paling lama diam;
   - *Menunggu balasan*: sudah di-follow up, pelanggan belum membalas;
   - *Riwayat*: termasuk yang sudah order / tidak jadi.
   Tombol: **Follow up sekarang (AI)**, **Sudah saya hubungi** (owner menghubungi sendiri),
   **Sudah order**, **Tidak jadi**, **Salin draf** (bila pesan belum terkirim).
   Lead otomatis jadi "Sudah order" bila ada `bot.orders` untuk nomor itu setelah niat order pertama.
3. **Cron** (workflow terpisah `workflows/follow-up-order.json`, id `follow-up-order`):
   tiap jam di menit 5, hanya di jam `FOLLOWUP_HOURS`, ambil lead dari `rpc/followup_due`,
   minta OpenRouter menulis pesan (bahasa santai, panggil "kak", sebut produk yang diminta,
   satu pertanyaan ringan, tanpa harga/promo karangan, tanpa emoji kecuali sesekali 🙏🏻),
   kirim lewat nomor bisnis, lalu catat hasilnya di `rpc/mark_followup`.

Lead **tidak** di-follow up otomatis bila: sudah ada order baru, ada tiket yang masih menunggu
owner (yang perlu bergerak owner, bukan pelanggan), sudah `FOLLOWUP_MAX` kali, atau ditandai
selesai/tidak jadi. Percobaan yang gagal tidak diulang sebelum `FOLLOWUP_AFTER_DAYS` hari lagi.

## Pengaturan (.env)

| Variabel | Default | Arti |
|---|---|---|
| `FOLLOWUP_ENABLED` | `true` | Cron aktif. Tombol dashboard tetap jalan walau `false`. |
| `FOLLOWUP_AFTER_DAYS` | `3` | Follow up setelah N hari tanpa aktivitas (boleh desimal, mis. `0.5`). |
| `FOLLOWUP_MAX` | `1` | Maksimal follow up per lead (termasuk "Sudah saya hubungi"). |
| `FOLLOWUP_HOURS` | `9-19` | Jam kirim, zona `GENERIC_TIMEZONE`. |
| `FOLLOWUP_BATCH` | `20` | Maksimal lead per jalan. |
| `WA_FOLLOWUP_TEMPLATE` | kosong | Nama template WhatsApp untuk follow up (lihat di bawah). |
| `WA_FOLLOWUP_TEMPLATE_LANG` | `id` | Kode bahasa template. |
| `WA_BUSINESS_PHONE_NUMBER_ID` | `1206698449192012` | Phone number id nomor bisnis (sama dengan workflow utama). |

Setelah mengubah `.env`: `docker compose --env-file .env up -d n8n wa-dashboard`.

## Aturan 24 jam WhatsApp (penting)

WhatsApp Cloud API hanya mengizinkan pesan bebas (teks biasa) dalam **24 jam sejak pesan
terakhir pelanggan**. Follow up 3 hari kemudian selalu di luar jendela itu, jadi harus memakai
**pesan template** yang sudah disetujui Meta. Tanpa template, Meta menolak dengan error 131047.

Perilaku workflow:
- pelanggan chat < 24 jam lalu (biasanya hanya lewat tombol "Follow up sekarang"): teks biasa;
- > 24 jam dan `WA_FOLLOWUP_TEMPLATE` diisi: kirim template, pesan AI masuk ke variabel `{{1}}`;
- > 24 jam dan template kosong: **tidak dikirim**. Draf pesan AI dan alasannya tampil di dashboard
  supaya bisa disalin dan dikirim manual.

### Membuat template di Meta

WhatsApp Manager -> Message templates -> Create template:
- Category: **Marketing** (follow up penawaran; Utility biasanya ditolak/dipindah ke Marketing)
- Name: mis. `follow_up_order`, Language: **Indonesian (id)**
- Body (satu variabel, tidak boleh di awal/akhir body):

  ```
  Halo kak, {{1}}

  Balas pesan ini kalau mau lanjut ya.
  ```

  Contoh isi variabel saat pengajuan: `kemarin sempat tanya kaos sablon 24 pcs. Masih jadi order?`
- Setelah status **Approved**, isi `.env`: `WA_FOLLOWUP_TEMPLATE=follow_up_order`, lalu restart n8n.

Karena template sudah diawali "Halo kak,", AI diminta tidak membuka dengan sapaan pada mode
template. Variabel template tidak boleh berisi baris baru, jadi pesan AI selalu satu paragraf.
Pesan template Marketing dikenai biaya per pesan oleh Meta.

## Pasang di server (setelah PR di-merge)

```bash
cd ~/simplified-cs-bot && git pull
make db-migrate FILE=db/001-schema.sql      # tabel bot.order_leads + fungsi (aman diulang)
make import                                  # workflow utama (backup otomatis dulu)
make import-followup                         # workflow cron follow up
docker compose --env-file .env up -d wa-dashboard
```

Lalu di editor n8n buka workflow **Follow Up Order Terhenti**, cek node *Kirim Follow Up WA*
memakai credential "WhatsApp account" (pilih ulang bila tanda merah), dan pastikan workflow aktif.

## Uji

- Tanpa n8n: `node tests/follow-up-order.test.mjs`.
- Coba cepat di server: set `FOLLOWUP_AFTER_DAYS=0.01` sementara, chat "mau order kaos" dari nomor
  uji, tunggu ~15 menit lalu klik "Follow up sekarang (AI)" di dashboard (masih dalam 24 jam,
  jadi terkirim sebagai teks biasa). Kembalikan ke 3 setelahnya.
- SQL: `SELECT bot_api.dashboard_leads('all');` di database savior.
