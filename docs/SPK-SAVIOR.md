# Integrasi SPK aplikasi SaViOr

Bot membaca data produksi dari aplikasi SaViOr (database `savior` yang sama, container
`savior-postgres`) untuk tiga hal:

1. **Progress projek pelanggan.** Saat pesan masuk, `bot_api.receive_customer` ikut mengembalikan
   `projek_savior`: projek milik nomor WhatsApp itu (dicocokkan dari nomor WhatsApp di invoice SaViOr,
   `0812…` / `+62 812…` dianggap sama dengan `62812…`). Isinya nama projek, qty, tahap sekarang
   (Potong, Jahit, Sablon, QC Packing, …), progress %, deadline, sisa hari, telat + berapa hari, dan
   ringkasan SPK. Dihitung langsung dari database setiap kali pesan masuk, jadi selalu terbaru.
   Bot menjawab progress secara umum (aturan 16 di prompt). Projek yang **lewat deadline** dan
   ditanyakan pelanggan dijawab dengan permintaan maaf + tahap sekarang tanpa janji tanggal baru, dan
   **tiket otomatis dibuka** di dashboard agar owner memberi estimasi.
2. **Contoh projek.** Workflow n8n **Sinkron SPK ke Knowledge** (`workflows/sinkron-spk-knowledge.json`)
   berjalan **setiap hari pukul 01.00 WIB**: membaca SPK lewat `bot_api.spk_knowledge`, mengelompokkan
   per jenis + model + bahan + sablon, lalu menulis ke Qdrant sebagai knowledge `contoh_projek`
   (source `savior_spk`), mis. "Contoh projek yang pernah dikerjakan SaViOr: Kaos, model Oblong,
   bahan Cotton Combed 30s, sablon DTF. Warna: Hitam, Putih. Sudah dikerjakan 12 projek, 24 sampai
   150 pcs per projek, terakhir November 2026." Dipakai untuk "pernah bikin …?" (aturan 17), dan jenis
   produk baru otomatis masuk daftar pilihan produk di alur order.
3. **Order ulang.** Pelanggan yang bilang "mau order lagi seperti kemarin" dikonfirmasi detailnya dari
   SPK projek sebelumnya (jenis, model, bahan, warna, sablon), lalu ditanya jumlah per ukuran dan
   tanggal (aturan 18). Order tetap tercatat lewat alur order dari chat yang sudah ada.

## Privasi

- Data per pelanggan **tidak** disimpan di Qdrant (Qdrant dibaca untuk semua pelanggan). Progress hanya
  dikirim ke model untuk nomor yang cocok, dan prompt melarang menyebut projek/pelanggan lain.
- Knowledge `contoh_projek` tidak memuat nama/nomor pelanggan, judul projek, nomor invoice, catatan
  desain, nama/nomor punggung, label merk, maupun gambar SPK.
- Role bot hanya diberi izin **baca per kolom**:
  `invoices (id, invoice_no, whatsapp)`,
  `production_orders (id, invoice_id, product_type, quantity, division, progress, status, deadline, updated_at)`,
  `production_spk (id, invoice_id, production_order_id, data, updated_at)`.
  Harga, alamat, pembayaran, dan data karyawan tetap tidak bisa dibaca bot.
- Projek yang dibuat manual di Produksi tanpa invoice tidak punya nomor WhatsApp, jadi tidak ikut.

## Pasang (Mac / server, setelah PR di-merge dan disetujui owner)

```bash
git pull
make backup                                  # cadangan database + Qdrant + n8n_data
make db-migrate FILE=db/001-schema.sql       # fungsi projek_savior, spk_knowledge, receive_customer baru
make db-grant-savior                         # sekali: izin baca kolom tabel SaViOr untuk role bot
make import                                  # impor 3 workflow (utama, follow up, sinkron SPK) + restart n8n
make sync-spk                                # isi knowledge contoh_projek sekarang (tanpa menunggu 01.00)
```

`make import` menimpa workflow utama dengan versi repo (edit lewat UI ikut tertimpa; `make export-workflow`
dulu bila perlu). Untuk hanya memasang workflow sinkron: `make import-spk`.

Cek: eksekusi **Sinkron SPK ke Knowledge** di n8n berhasil, dan Qdrant punya point `source = savior_spk`.
Bila izin baca belum diberikan, eksekusi berhenti di *Gagal Baca SPK* dan knowledge lama tidak diubah;
balasan bot tetap jalan (projek_savior kosong). Jalankan `make db-grant-savior` lagi bila tabel
`production_spk` baru dibuat aplikasi SaViOr setelahnya.

Dashboard WA, menu **Knowledge**: knowledge ini tampil di label tersendiri **Order / SPK** (paling atas) dengan
tanda *Otomatis dari SPK* dan tidak bisa diedit dari dashboard. Setiap knowledge menampilkan **Ditambah** (pertama kali
masuk), **Diupdate** (terakhir isinya berubah) dan, untuk Order / SPK, **Sinkron terakhir**. Node *Ambil Waktu SPK
Lama* membaca waktu point lama supaya waktu ditambah tetap dan waktu diupdate hanya berganti bila isinya berubah.

Pengaturan: `SPK_KNOWLEDGE_BULAN` (default 24) membatasi SPK yang diubah dalam N bulan terakhir.
Jadwal 01.00 diubah di node *Setiap Hari 01.00*. Point `savior_spk` ditimpa setiap sinkron, jadi edit
manual di menu Knowledge dashboard untuk point ini akan hilang.

## Tes

```bash
node tests/spk-knowledge.test.mjs            # tanpa n8n/database
bash tests/sandbox/setup.sh && node tests/scenarios/run.mjs P,F,G   # sandbox, skenario grup P
```
