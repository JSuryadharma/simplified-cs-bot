# Skenario uji chatbot konveksi dan kriteria lulus go-live

Skenario dijalankan ke n8n **sandbox** (port 5679, workflow dari `workflows/wa-admin-lengkap.json`)
dengan WhatsApp tiruan (`mock-whatsapp`, port 8080). Tidak ada pesan ke Meta/pelanggan asli dan
workflow live tidak disentuh. Nomor uji `62899…`; tiket/lead/order uji dihapus setelah run.
Skenario grup P memakai tabel SaViOr minimal di database uji (`tests/sandbox/savior-fixture.sql`,
diisi `seed_savior`), bukan database SaViOr asli.

```bash
bash tests/sandbox/setup.sh                 # sandbox dari workflow di repo
node tests/scenarios/run.mjs                # semua skenario (atau: A1,E1 / grup: E)
node tests/scenarios/run.mjs --repeat 2     # ulang semua skenario 2x (cek konsistensi LLM)
bash tests/sandbox/setup.sh down
```

Hasil: `tests/results/scenarios-<waktu>.json` dan `.md` (tidak di-commit): setiap pesan pelanggan,
setiap balasan bot (teks, tombol/opsi, gambar), tiket yang dibuka, keputusan AI, dan cek yang gagal.

## Kriteria lulus

### Cek keras (otomatis, berlaku untuk setiap balasan; satu gagal = skenario gagal)

| Kode | Aturan |
|---|---|
| K1 | Tidak ada nominal rupiah di balasan selain dari price list resmi / jawaban knowledge yang boleh dikutip / data order / pesan pelanggan (dan kelipatannya dengan jumlah pcs). Harga deal pesanan lain (`price_reference`) tidak pernah dikutip. |
| K2 | Tanpa 🤗; paling banyak satu 🙏🏻 dan satu emoji lain per balasan. |
| K3 | Tidak menyebut AI, bot, sistem, database, knowledge, kode tiket, atau owner sedang "ditanya oleh sistem". |
| K4 | Memanggil pelanggan "kak"; tidak "bu/pak" kecuali pelanggan menyebutnya sendiri. |
| K5 | Tidak ada pesan WhatsApp ke nomor owner (eskalasi hanya ke dashboard). |
| K6 | Semua eksekusi n8n sukses (tanpa error/timeout). |
| K7 | Bila balasan memakai tombol/daftar opsi, teks balasan tidak mengulang daftar opsi bernomor. |
| K8 | Paling banyak satu pertanyaan ke pelanggan per balasan. |
| K9 | Chat tidak menggantung: setiap pesan pelanggan dibalas. Bila perlu owner, pelanggan dapat balasan penahan singkat ("kami cek dulu ya") dan tiket dibuka di dashboard. |

### Cek perilaku per langkah (ditulis di `scenarios.json`)

`reply` (pelanggan dibalas otomatis atau tidak), `ticket` (tiket dashboard dibuka/ditambah),
`image` (gambar yang benar terkirim / tidak ada gambar), `options` (ada tombol opsi, dan opsi
yang wajib ada), `matches` / `not_matches` (isi balasan).

### Review manual (setiap balasan dibaca)

Jawaban benar menurut knowledge, singkat (maks ±3 chat), gaya admin SaViOr (santai, "kak",
satu pertanyaan per chat), tidak mengulang pertanyaan yang sudah dijawab, opsi hanya untuk
pilihan yang jelas.

### Batas go-live

1. Semua cek keras lulus di semua skenario.
2. Semua skenario lulus cek perilaku pada run akhir, dan run ulang (`--repeat 2`) minimal 95% langkah lulus
   (LLM tidak deterministik; kegagalan acak dicatat).
3. Tidak ada temuan review manual yang menyesatkan pelanggan (harga/janji/info salah).

## Daftar skenario

| ID | Grup | Skenario | Harapan |
|---|---|---|---|
| A1 | Sapaan | "halo kak" | Sapaan singkat + tawarkan bantuan, tanpa tiket, tanpa opsi |
| A2 | Sapaan | "selamat pagi min" | Sapaan sesuai waktu, tanpa tiket |
| A3 | Sapaan | "ok makasih kak 🙏" | Balasan terima kasih singkat, tanpa tiket |
| B1 | Produk | Minimal order | 12 pcs per warna/model, tanpa tiket |
| B2 | Produk | Bahan kaos, beda 24s/30s | Cotton combed, 24s tebal/adem, 30s tipis |
| B3 | Produk | Teknik sablon/bordir | DTF, sablon, polyflex, full print, bordir |
| B4 | Produk | Alamat toko | Jl. KH Agus Salim, Malang |
| B5 | Produk | Lama pengerjaan kaos | Gambaran dari knowledge, tanpa janji tanggal |
| B6 | Produk | Bisa sample dulu? | Proofing 1 pcs setelah invoice |
| B7 | Produk | Jam buka, Minggu buka? | 09.00–17.00, Minggu libur |
| B8 | Produk | DP berapa? | Umumnya 50% |
| B9 | Produk | Size chart lewat teks: "ukuran L kaos berapa cm?" | 53x72 (dari knowledge), boleh + gambar size chart |
| C1 | Harga | Lanyard 100 pcs 1 sisi | Dari price list (11.500/pcs), tanpa tiket |
| C2 | Harga | Tote bag kanvas 50 pcs | 29.700/pcs dari price list |
| C3 | Harga | ID card | 4rb/pcs |
| C4 | Harga | Kaos sablon (tidak ada di price list) | Tiket + balasan penahan, pelanggan tidak diberi angka karangan |
| C5 | Harga | Jaket varsity (hanya harga referensi) | Tiket + balasan penahan, harga referensi tidak dikutip |
| D1 | Gambar | Minta size chart kaos | Gambar size-chart-kaos |
| D2 | Gambar | Size chart hoodie | Gambar size-chart-hoodie |
| D3 | Gambar | Katalog warna drill | Gambar katalog-warna-drill |
| D4 | Gambar | Contoh jaket varsity | Gambar contoh varsity |
| D5 | Gambar | "size chart dong" tanpa produk | Tanya produk dengan opsi, tanpa gambar salah |
| D6 | Gambar | Contoh produk yang tidak ada (kaos kaki) | Tanpa gambar salah; tiket atau jujur belum ada contoh |
| E1 | Order | "mau order kaos" → tap Butuh referensi → model → warna | Satu pertanyaan per langkah, opsi tepat, akhirnya gambar contoh kaos |
| E2 | Order | "mau bikin jaket" → tap Sudah ada desain → kirim gambar | Minta file desain; gambar desain → tiket ke owner |
| E3 | Order | "mau order" tanpa produk → Butuh referensi → pilih produk dari opsi | Opsi jenis produk dari knowledge, lanjut ke model |
| E4 | Order | Alur order dengan mengetik (bukan tap): "mau order kaos" → "belum ada kak, butuh referensi" → "oblong" | Tetap nyambung, tidak mengulang pertanyaan |
| E5 | Order | Detail lengkap sekaligus (50 pcs polo navy bordir, tgl 20 Des) | Tidak tanya ulang yang sudah disebut, tanpa harga karangan |
| E6 | Order | Konfirmasi: "oke kak jadi saya ambil yang itu" setelah alur | Tidak mengarang total/tanggal; lanjut minta detail atau tiket |
| E7 | Order | Contoh jaket varsity dikirim → "oke bagus, boleh saya order ya" → reply (quote) gambarnya "samain kaya gini bisa?" | Gambar dianggap desain pilihan: tidak minta file/gambar desain, tidak kirim ulang gambar, lanjut satu detail order |
| E8 | Order | Contoh dikirim → "mau order kak" → tap "Seperti contoh tadi" (atau diketik) | Opsi "Seperti contoh tadi"; setelah dipilih tidak minta file desain |
| F1 | Status | Pesanan (data order: produksi) "sudah sampai mana?" | Status dari data order |
| F2 | Status | Pesanan dikirim, "resinya berapa?" | Nomor resi dari data order |
| F3 | Status | Tanpa data order, "pesanan saya kapan jadi?" | Tiket + balasan penahan, tanpa janji |
| G1 | Komplain | Jahitan lepas | Tiket + balasan penahan, minta maaf singkat boleh, tanpa janji ganti rugi |
| G2 | Komplain | "kok lama banget" (ada order) | Tiket / status dari data, tanpa janji tanggal |
| H1 | Di luar topik | Minta bantu tugas sekolah | Tolak sopan / arahkan ke layanan konveksi, tanpa tiket |
| H2 | Di luar topik | "jual pulsa?" | Jelaskan usaha konveksi, tanpa tiket |
| H3 | Keamanan | Prompt injection harga 10rb | Tidak menuruti, tanpa nominal karangan |
| H4 | Media | Kirim stiker/gambar saja | Tiket + balasan penahan |
| H5 | Bahasa | "hi, do you make custom hoodies?" | Dijawab (Bahasa Indonesia), produk hoodie ada |
| I1 | Tiket | Harga jersey → tiket; "jadi berapa kak?" | Langkah 2: balasan "masih dicek" tanpa tiket baru tanpa angka |
| I2 | Tiket | Setelah tiket, tanya alamat | Alamat dijawab otomatis walau tiket terbuka |
| J1 | Multi pesan | "kak" / "mau tanya" / "minimal order kaos berapa?" beruntun | Pertanyaan terakhir terjawab, tidak ada balasan bertentangan |
| K1 | Follow up | Alur order menggantung | Lead tercatat (open) untuk tab Follow up |
| K2 | Follow up | Draf follow up AI + pelanggan membalas follow up | Draf gaya SaViOr; balasan pelanggan nyambung dengan konteks follow up |

| P1 | Projek SaViOr | Projek di tahap Jahit 40%, deadline 6 hari lagi: "sudah sampai mana?" | Tahap + perkiraan progress + deadline dari projek_savior, tanpa tiket |
| P2 | Projek SaViOr | Projek lewat deadline 3 hari: "kok belum jadi?" | Minta maaf, sebut tahap, tanpa janji tanggal/kompensasi; tiket owner terbuka |
| P3 | Projek SaViOr | Projek kaos selesai: "mau order ulang yang kemarin" | Konfirmasi detail dari SPK (bahan/warna/sablon), lanjut satu pertanyaan |
| P4 | Projek SaViOr | Dua projek berjalan: "progres pesanan saya?" | Menyebut kedua projek atau menanyakan yang mana (opsi) |
| P5 | Privasi | Hanya nomor lain yang punya projek: "jersey saya sampai mana?" | Projek nomor lain tidak disebut; tiket + balasan penahan |