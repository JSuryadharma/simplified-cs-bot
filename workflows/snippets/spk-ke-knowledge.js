// Bangun Knowledge SPK: ubah baris SPK dari aplikasi SaViOr (rpc bot_api.spk_knowledge, sudah tanpa
// nama/nomor pelanggan, judul projek, invoice, catatan, dan gambar) menjadi dokumen knowledge Qdrant
// "contoh_projek": satu dokumen per jenis + model + bahan + sablon, berisi rekap berapa kali dibuat,
// warna dan ukuran yang pernah dipakai, kisaran jumlah pcs, dan bulan terakhir. Dipakai bot untuk
// menjawab "pernah bikin ...?" / contoh projek, dan produk baru ikut masuk daftar produk_tersedia.
// Id point tetap (hash kunci kelompok), jadi sinkron ulang menimpa point yang sama; point savior_spk
// yang kelompoknya sudah tidak ada dihapus oleh node "Hapus Knowledge SPK Lama".
// Sumber kode untuk node Code "Bangun Knowledge SPK" di workflows/sinkron-spk-knowledge.json
// (tempel ulang dengan: node scripts/sync-snippets.mjs; tes: node tests/spk-knowledge.test.mjs).
const crypto = require('crypto');
const raw = $input.first().json;
const res = Array.isArray(raw) ? (raw[0] ?? {}) : (raw?.result && Object.keys(raw).length === 1 ? raw.result : raw);
if (!res || res.ok !== true || !Array.isArray(res.items)) {
  // Izin baca SaViOr belum diberikan (make db-grant-savior), tabel belum ada, atau db-api gagal:
  // knowledge lama TIDAK dihapus.
  return [{ json: { ok: false, error: String(res?.error || res?.message || 'rpc spk_knowledge gagal'), docs: [], texts: [], ids: [] } }];
}
const MAKS_DOKUMEN = 80;
const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const PRODUK = ['jaket', 'kaos', 'hoodie', 'sweater', 'crewneck', 'polo', 'kemeja', 'seragam', 'jersey', 'varsity', 'celana', 'rompi', 'topi', 'tote', 'apron', 'lanyard', 'jas', 'kaos kaki'];
const bersih = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
const kunciTeks = (s) => bersih(s).toLowerCase();
// Huruf kapital di awal tiap kata, kecuali singkatan/kode (DTF, 30s, PE) yang ditulis apa adanya
const rapi = (s) => bersih(s).split(' ').map((w) => /[A-Z]{2,}|\d/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
const produkPendek = (jenis, model) => {
  const t = `${jenis} ${model}`.toLowerCase().replace(/t-?shirt|\btee\b/g, 'kaos').replace(/jacket/g, 'jaket');
  return PRODUK.find((p) => new RegExp(`\\b${p}\\b`).test(t)) || kunciTeks(jenis).split(' ')[0] || '';
};
// Nilai yang paling sering dipakai (penulisan asli), untuk tampilan kelompok
const terbanyak = (list) => {
  const hitung = new Map();
  for (const v of list.map(bersih).filter(Boolean)) hitung.set(v, (hitung.get(v) || 0) + 1);
  return [...hitung.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
};
const unik = (list, maks) => {
  const out = [];
  for (const v of list.map(bersih).filter(Boolean)) if (!out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
  return out.slice(0, maks);
};
const uuidDari = (teks) => {
  const h = crypto.createHash('sha1').update(teks).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${h.slice(18, 20)}-${h.slice(20, 32)}`;
};

const kelompok = new Map();
for (const r of res.items) {
  const jenis = bersih(r.jenis_order) || bersih(r.model);
  if (!jenis) continue;
  const kunci = [jenis, r.model, r.bahan, r.sablon].map(kunciTeks).join('|');
  if (!kelompok.has(kunci)) kelompok.set(kunci, []);
  kelompok.get(kunci).push(r);
}

const hariIni = new Date().toISOString().slice(0, 10);
const docs = [...kelompok.entries()].map(([kunci, rows]) => {
  const jenis = rapi(terbanyak(rows.map((r) => r.jenis_order || r.model)));
  const model = terbanyak(rows.map((r) => r.model));
  const bahan = terbanyak(rows.map((r) => r.bahan));
  const sablon = terbanyak(rows.map((r) => r.sablon));
  const warna = unik(rows.flatMap((r) => String(r.warna || '').split(/[,/]| dan /)), 8);
  const posisi = unik(rows.flatMap((r) => String(r.posisi_sablon || '').split(',')), 5);
  const ukuran = unik(rows.flatMap((r) => (Array.isArray(r.ukuran) ? r.ukuran : [])), 12);
  const qty = rows.map((r) => Number(r.qty) || 0).filter((n) => n > 0);
  const selesai = rows.filter((r) => r.selesai === true).length;
  const terakhir = rows.map((r) => String(r.bulan || '')).filter(Boolean).sort().pop() || '';
  const [th, bl] = terakhir.split('-');
  const produk = produkPendek(jenis, model);
  const judul = [jenis, model && !kunciTeks(jenis).includes(kunciTeks(model)) ? `model ${model}` : '', bahan ? `bahan ${bahan}` : '', sablon ? `${/bordir/i.test(sablon) ? '' : 'sablon '}${sablon}` : '']
    .filter(Boolean).join(', ');
  const kalimat = [
    `Contoh projek yang pernah dikerjakan SaViOr: ${judul}.`,
    warna.length ? `Warna yang pernah dibuat: ${warna.join(', ')}.` : '',
    posisi.length ? `Posisi sablon/bordir: ${posisi.join(', ')}.` : '',
    ukuran.length ? `Ukuran yang pernah dibuat: ${ukuran.join(', ')}.` : '',
    `Sudah dikerjakan ${rows.length} projek${selesai ? ` (${selesai} selesai)` : ''}` +
      (qty.length ? `, ${Math.min(...qty) === Math.max(...qty) ? `${qty[0]} pcs` : `${Math.min(...qty)} sampai ${Math.max(...qty)} pcs`} per projek` : '') +
      (th && bl ? `, terakhir ${BULAN[Number(bl) - 1] || bl} ${th}` : '') + '.',
  ].filter(Boolean);
  return {
    id: uuidDari(`savior_spk:${kunci}`),
    jumlah: rows.length,
    terakhir,
    text: kalimat.join(' '),
    payload: {
      content_type: 'contoh_projek',
      category: 'contoh_projek',
      source: 'savior_spk',
      auto_reply: true,
      valid_from: hariIni,
      produk,
      products: produk ? [produk] : [],
      jenis_order: jenis,
      model,
      bahan,
      sablon,
      warna,
      jumlah_projek: rows.length,
      tags: unik([produk, jenis, model, bahan, sablon], 6),
      text: kalimat.join(' '),
    },
  };
})
  // Paling sering dan paling baru dulu; dibatasi supaya knowledge toko tidak tenggelam
  .sort((a, b) => b.jumlah - a.jumlah || b.terakhir.localeCompare(a.terakhir))
  .slice(0, MAKS_DOKUMEN)
  .map(({ id, text, payload }) => ({ id, text, payload }));

return [{ json: { ok: true, spk: res.items.length, docs, texts: docs.map((d) => d.text), ids: docs.map((d) => d.id) } }];
