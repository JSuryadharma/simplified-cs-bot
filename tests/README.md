# Uji percakapan chatbot

Kasus ada di `conversations/cases.json` (pelanggan dengan/tanpa gambar, dan perintah owner).
Tes berjalan di instance n8n sandbox (port 5679) dengan salinan data n8n; node WhatsApp
diganti HTTP ke `mock-whatsapp`, jadi tidak ada pesan yang keluar ke Meta dan workflow live
tidak disentuh. Data uji (kontak 62899…, order TEST-…) tetap masuk ke database bot.

```bash
bash tests/sandbox/setup.sh                 # salin data + jalankan sandbox
node tests/run-conversation-tests.mjs       # semua kasus (atau: C09,C10)
bash tests/sandbox/setup.sh down            # hentikan sandbox + hapus salinan data
```

Uji dengan perbaikan akses file aset:
`SANDBOX_BLOCK_N8N_FILES=false SANDBOX_RESTRICT_FILE_ACCESS_TO=/home/node/.n8n/storage bash tests/sandbox/setup.sh`

Hasil tersimpan di `results/` (JSON per run + `report.html`).

## Tes pemecah balasan

Node **Pecah Balasan** (balasan panjang dipecah jadi beberapa chat WhatsApp per kalimat) punya
tes sendiri yang tidak butuh n8n:

```bash
node tests/split-reply.test.mjs
```

Kode node ada di `workflows/snippets/pecah-balasan.js`; kalau file itu diubah, tempel ulang ke
node "Pecah Balasan" di `workflows/wa-admin-lengkap.json` (atau di editor n8n).

## Tes opsi jawaban dari AI

AI mengisi field `opsi` hanya bila pertanyaannya ke pelanggan punya beberapa pilihan jelas
(mis. "Sudah ada desain" / "Butuh referensi", atau jenis produk dari Qdrant). Chat balasan terakhir
lalu dikirim sebagai pesan interaktif WhatsApp (tombol / list); opsi yang diketuk masuk dengan id
`opt:<opsi>|q:<pertanyaan>`. Tes (tanpa n8n), termasuk alur lama yang tidak berubah:

```bash
node tests/reply-options.test.mjs
```

Kode node "Siapkan Pesan Opsi" ada di `workflows/snippets/opsi-balasan.js` (tes gagal kalau isi node berbeda).

## Tes emoji

Emoji 🤗 tidak pernah dikirim ke pelanggan (dibuang di node *Parse Keputusan AI*), dan teks tetap bot tanpa emoji:

```bash
node tests/emoji.test.mjs
```

## Tes eskalasi

Eskalasi hanya membuka tiket di dashboard, tanpa pesan WhatsApp ke owner:

```bash
node tests/escalation.test.mjs
```

## Tes follow up

Deteksi percakapan menggantung di workflow utama (node **Siapkan Catat Lead**, kode
`workflows/snippets/catat-lead-order.js`: niat order dan pertanyaan bot), follow up di backend dashboard
(`dashboard/followup.mjs`: pengaturan, prompt AI, perapian pesan, payload WhatsApp text/template, aturan
24 jam, draf lalu kirim dengan AI/n8n palsu) dan workflow n8n kirim follow up
(`workflows/snippets/validasi-kirim-follow-up.js`). Tanpa n8n:

```bash
node tests/follow-up-order.test.mjs
```

Lihat `docs/FOLLOW-UP.md`.

## Tes balas tiket dengan gambar

Dashboard bisa melampirkan gambar (aset knowledge JPG/PNG atau upload, maks 5 MB) saat membalas
tiket. Kode node ada di `workflows/snippets/validasi-perintah-owner.js` dan
`workflows/snippets/siapkan-kirim-jawaban.js` (tempel ulang ke node dengan nama yang sama bila diubah).

```bash
node tests/owner-reply-image.test.mjs
```
