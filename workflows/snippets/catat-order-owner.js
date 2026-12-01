// Siapkan Order dari Owner: setelah balasan owner ke tiket terkirim (dari dashboard atau dari WA owner),
// catat / konfirmasi order chat pelanggan itu di bot.orders (rpc catat_order_chat):
// - jumlah per ukuran di pertanyaan tiket (pesan pelanggan) atau di balasan owner ikut dicatat,
// - balasan yang mengonfirmasi order ("akan kami proses ya orderannya", "siap kami kerjakan",
//   "pesanannya kami catat") membuat status order 'dikonfirmasi'.
// Cabang samping dari "Hasil Tiket Selesai"; gagal di sini tidak mengganggu jawaban ke dashboard.
// Sumber kode untuk node Code "Siapkan Order dari Owner" (tempel: node scripts/sync-snippets.mjs;
// tes: node tests/order-chat.test.mjs).

// --- parsePesanan: sama persis dengan di catat-order-chat.js ---
function parsePesanan(teks, bolehTotal) {
  const t = String(teks || '').replace(/[*_~]/g, ' ');
  const UK = '([2-6]\\s?XL|X{1,3}S|X{1,4}L|S|M|L|all\\s?size)';
  const SAT = '(?:\\s*(?:pcs|pc|psc|potong|pasang|buah|biji|lembar|lbr))?';
  const AWAL = '(?:^|[\\s,;/(+&-])(?:uk(?:uran)?\\.?\\s*|size\\s*)?';
  // bukan harga: "S 65.000", "M 70rb", "L 75 ribu"
  const AKHIR = '(?=$|[\\s,;/)+&-]|\\.(?!\\d))(?!\\s*(?:rb|ribu|rbu|k|jt|juta|rp)\\b)';
  const norm = (u) => u.toUpperCase().replace(/\s+/g, '').replace(/^ALLSIZE$/, 'ALL SIZE');
  const ambil = (re, iUk, iQty) => {
    const map = new Map();
    for (const m of t.matchAll(re)) {
      const qty = Number(m[iQty]);
      if (qty > 0 && qty <= 99999) map.set(norm(m[iUk]), qty);
    }
    return [...map].map(([ukuran, qty]) => ({ ukuran, qty }));
  };
  // "S: 5 pcs", "uk M = 3", "XL 10pcs", "2XL - 4"
  let items = ambil(new RegExp(AWAL + UK + '\\s*[:=\\-]?\\s*(\\d{1,5})' + SAT + AKHIR, 'gi'), 1, 2);
  // "5 pcs S", "3 M", "10 pcs ukuran XL"
  if (!items.length) items = ambil(new RegExp('(?:^|[\\s,;/(+&-])(\\d{1,5})' + SAT + '\\s*(?:uk(?:uran)?\\.?\\s*|size\\s*)?(?<![a-z])' + UK + AKHIR, 'gi'), 2, 1);
  if (!items.length && bolehTotal && !/\?|\bberapa\b|\bbrp\b|\bharga\b|\bminimal\b|\bmin\.?\s*order\b/i.test(t)) {
    const m = t.match(/(?:^|\s)(\d{1,5})\s*(pcs|pc|psc|potong|buah|lusin)\b/i);
    if (m) items = [{ ukuran: '', qty: Number(m[1]) * (/lusin/i.test(m[2]) ? 12 : 1) }];
  }
  return items;
}
// --- akhir parsePesanan ---

const tiket = $input.first().json;
const answer = String(tiket.answer || '').trim();
const question = String(tiket.question || '').trim();
const kalimat = answer.toLowerCase();
const tolak = /\b(belum|tidak|tdk|gak|ga|nggak|enggak|blm|tak)\s+(bisa\s+|dapat\s+|bs\s+)?(di)?(proses|terima|kerjakan|buat|produksi|ambil)/i.test(kalimat) || /\bmaaf\b.*\b(tidak|belum|gak|ga)\b/i.test(kalimat);
const setuju = /\b(di)?proses\b|\bkami\s+(buat|buatkan|bikin|bikinkan|kerjakan|catat|siapkan|produksi)\b|\b(order|pesanan)(an)?(nya)?\s+(sudah\s+|kami\s+)*(terima|diterima|catat|dicatat|lanjut|lanjutkan|masuk|kami\s+terima)\b|\bsiap\s+(kami\s+)?(produksi|kerjakan|buat|proses)\b|\blanjut\s+(produksi|order|pesanan)\b|\bdeal\b|\bfix\s+(order|pesan)/i.test(kalimat);
// Pertanyaan balik ke pelanggan ("mau diproses sekarang kak?") bukan konfirmasi
const tanya = /\?\s*(🙏🏻|🙏)?\s*$/u.test(answer);
const konfirmasi = Boolean(answer) && setuju && !tolak && !tanya;

// Owner menolak / belum bisa: tidak dicatat sebagai order
let items = tolak ? [] : parsePesanan(answer, konfirmasi);
if (!items.length && !tolak) items = parsePesanan(question, konfirmasi);

return [{ json: {
  catat: Boolean(tiket.customer_phone) && (konfirmasi || items.length > 0),
  body: {
    p_phone: tiket.customer_phone,
    p_name: null,
    p_items: items,
    p_konteks: null,
    p_text: konfirmasi ? answer : question,
    p_sumber: 'owner',
    p_konfirmasi: konfirmasi
  }
} }];
