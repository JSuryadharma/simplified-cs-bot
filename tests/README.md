# Uji percakapan chatbot

Skenario pelanggan konveksi (sapaan, pertanyaan produk/harga/MOQ/bahan/ukuran, permintaan gambar, alur
order dengan tombol maupun mengetik, status pesanan, komplain, di luar topik, tiket terbuka, pesan beruntun,
follow up) ada di `scenarios/scenarios.json`; daftar dan kriteria lulus go-live di `scenarios/SKENARIO.md`.

Tes berjalan di n8n **sandbox** (port 5679) dengan workflow dari `workflows/wa-admin-lengkap.json`:
node WhatsApp diganti HTTP ke `mock-whatsapp`, tanpa credential WhatsApp, database bot terpisah
(`db-test` + PostgREST di 127.0.0.1:3012). Tidak ada pesan ke Meta, workflow/database live tidak disentuh,
dan tiket uji tidak muncul di dashboard. Model AI sama dengan live (OpenRouter, butuh `OPENROUTER_API_KEY`).

```bash
bash tests/sandbox/setup.sh                 # sandbox dari workflow di repo (atau: setup.sh file-export.json)
node tests/scenarios/run.mjs                # semua skenario (atau: A1,E1 / grup: E), 4 paralel
node tests/scenarios/run.mjs --repeat 2     # ulang 2x untuk cek konsistensi LLM
bash tests/sandbox/setup.sh down            # hentikan sandbox + hapus data uji
```

Hasil tersimpan di `results/scenarios-<waktu>.md` dan `.json` (tidak di-commit): setiap balasan bot,
tombol opsi, gambar, tiket, lead, keputusan AI, dan cek yang gagal.

Kode node **Siapkan Keputusan AI** (prompt) dan **Parse Keputusan AI** (guardrail) ada di
`workflows/snippets/`; setelah mengubah snippet jalankan `node scripts/sync-snippets.mjs`.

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

## Tes gambar dari admin sebagai referensi desain

Pelanggan yang me-reply (quote) gambar contoh dari admin ("samain kaya gini bisa?"), memuji gambar lalu mau
order, atau mengetuk "Seperti contoh tadi" tidak diminta kirim file desain lagi: gambar itu jadi desain pilihan
(`konteks_order` "desain: contoh <asset_id>") dan bot lanjut ke detail order berikutnya. Gambar yang dikirim
bot/owner dicatat di `bot.sent_media` (rpc `record_sent_media`), konteksnya dibaca sebelum AI (rpc
`media_context`, node *DB Konteks Gambar* + *Gabung Konteks Gambar*). Database yang belum dimigrasi tidak
membuat alur gagal (konteks gambar kosong saja). Tes tanpa n8n:

```bash
node tests/referensi-gambar.test.mjs
```

Skenario sandbox: `node tests/scenarios/run.mjs E7,E8` (langkah `reply_image` = me-reply gambar terakhir dari bot).

## Pesanan lengkap dari chat ke Order

Jumlah per ukuran dari pelanggan (node *Siapkan Catat Order*) dan konfirmasi owner atas tiket
(node *Siapkan Order dari Owner*) dicatat ke `bot.orders` lewat rpc `catat_order_chat`. Tes tanpa n8n:

```bash
node tests/order-chat.test.mjs
```

Tes SQL manual: lihat [docs/ORDER-CHAT.md](../docs/ORDER-CHAT.md).
