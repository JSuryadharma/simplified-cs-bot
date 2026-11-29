# Follow up percakapan yang menggantung

Percakapan yang menggantung dicatat dan ditampilkan di dashboard bila sudah diam N hari. Ada dua jenis:
order yang belum dilanjutkan, dan pertanyaan admin yang belum dijawab pelanggan. **Tidak ada kiriman
otomatis.** Pesan follow up hanya dikirim setelah owner menekan tombol.

## Alurnya

1. **Catat percakapan** (workflow utama, node *Siapkan Catat Lead* -> *DB Catat Lead Order*, tabel
   `bot.order_leads`). Setiap pesan pelanggan yang sudah diputuskan AI dikirim ke `rpc/track_lead`:
   - **Order**: pesan dengan niat order ("mau order kaos", "bisa bikin jaket 30 pcs?", opsi alur order,
     atau AI mengisi `konteks_order`). Tetap aktif sampai ada order, atau owner menekan *Selesai*.
   - **Pertanyaan**: balasan bot menanyakan sesuatu (kalimat terakhir diakhiri "?" atau memberi pilihan
     opsi). Sapaan dan basa-basi seperti "Ada lagi yang bisa dibantu?" tidak dihitung. Tertutup sendiri
     bila pelanggan sudah menjawab dan bot tidak bertanya lagi.
   - Setiap pelanggan membalas, jam diam mulai dari nol.
   Cabang ini terpisah dari alur balasan; kalau gagal, balasan ke pelanggan tetap jalan.
2. **Dashboard, tab Follow up** (`/wa/`):
   - *Perlu follow up*: diam >= N hari dan tidak ada tiket yang menunggu owner;
   - *Sudah di-follow up*: sudah dikirimi follow up, pelanggan belum membalas;
   - *Riwayat*: semua, termasuk yang sudah order atau selesai.
   Percakapan otomatis jadi "Sudah order" bila ada `bot.orders` untuk nomor itu.
3. **Tombol** (`dashboard/followup.mjs`):
   - **Follow up**: AI (OpenRouter) menulis draf. Bahasanya santai, memanggil "kak", menyebut hal yang
     menggantung, tanpa harga atau promo karangan, dan tanpa emoji kecuali sesekali 🙏🏻. Belum ada yang
     dikirim. Draf bisa diubah, ditulis ulang, atau dibatalkan.
   - **Kirim**: draf dikirim lewat webhook n8n `followup/send`, lalu hasilnya dicatat di `rpc/mark_followup`.
   - **Selesai**: percakapan ditutup tanpa follow up.
4. **Pengiriman WhatsApp** (workflow n8n `workflows/follow-up-order.json`, "Kirim Follow Up Order",
   ikut `make import`): hanya webhook `POST /webhook/followup/send` (header `x-dashboard-secret`)
   yang meneruskan pesan ke Graph API lewat nomor bisnis. n8n dipakai untuk langkah ini karena token
   WhatsApp disimpan di credential n8n "WhatsApp account", bukan di `.env`.

## Pengaturan (menu Pengaturan di dashboard)

Disimpan di `bot.settings` (key `followup`) dan langsung berlaku. Form selalu terisi nilai yang sedang
berlaku. Tombol **Kembalikan ke default** mengisi default dari `.env`.

| Di menu Pengaturan | Default (.env) | Nilai awal | Arti |
|---|---|---|---|
| Tampilkan setelah N hari | `FOLLOWUP_AFTER_DAYS` | `3` | Bilangan bulat 1-60. |
| Nama template WhatsApp | `WA_FOLLOWUP_TEMPLATE` | kosong | Template untuk follow up > 24 jam (lihat di bawah). |
| Bahasa template | `WA_FOLLOWUP_TEMPLATE_LANG` | `id` | Kode bahasa template. |

## Aturan 24 jam WhatsApp (penting)

WhatsApp Cloud API hanya mengizinkan pesan bebas (teks biasa) dalam **24 jam sejak pesan
terakhir pelanggan**. Follow up 3 hari kemudian selalu di luar jendela itu, jadi harus memakai
**pesan template** yang sudah disetujui Meta. Tanpa template, Meta menolak dengan error 131047.

Perilaku tombol Kirim:
- pelanggan chat < 24 jam lalu: teks biasa;
- > 24 jam dan nama template diisi di menu Pengaturan: kirim template, pesan masuk ke variabel `{{1}}`;
- > 24 jam dan template kosong: tombol Kirim diganti **Salin**, supaya pesan bisa dikirim manual.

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
- Setelah status **Approved**, isi nama template (`follow_up_order`) di dashboard, menu Pengaturan, lalu Simpan.

Karena template sudah diawali "Halo kak,", AI diminta tidak membuka dengan sapaan pada mode
template, dan sapaan di awal pesan (juga hasil edit owner) dibuang. Variabel template tidak boleh berisi baris baru, jadi pesan AI selalu satu paragraf.
Pesan template Marketing dikenai biaya per pesan oleh Meta.

## Pasang di server (setelah PR di-merge)

```bash
cd ~/simplified-cs-bot && git pull
make db-migrate FILE=db/001-schema.sql      # kolom reason + track_lead baru (aman diulang)
make import                                  # workflow utama + "Kirim Follow Up Order" (backup otomatis dulu)
docker compose --env-file .env up -d wa-dashboard
```

Pastikan node *Kirim Follow Up WA* di workflow **Kirim Follow Up Order** memakai credential "WhatsApp
account" dan workflow aktif. Log: `docker compose --env-file .env logs -f wa-dashboard | grep follow-up`.

## Uji

- Tanpa n8n: `node tests/follow-up-order.test.mjs`.
- Di server: chat "ada ukuran XXL?" dari nomor uji (bot menjawab dengan pertanyaan), lalu lihat tab
  Follow up -> Riwayat. Tombol Follow up bisa langsung dicoba dari sana.
- SQL: `SELECT bot_api.dashboard_leads('all');` di database savior.
