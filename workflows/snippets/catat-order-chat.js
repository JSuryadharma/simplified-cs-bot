// Siapkan Catat Order: pesan pelanggan yang memuat jumlah per ukuran (mis. "S: 5 pcs, M: 3 pcs,
// L: 2, XL: 10") dalam alur order dicatat ke bot.orders (rpc catat_order_chat, tab Order di
// dashboard), baik pesan itu lalu dijawab AI maupun dieskalasi ke owner. Konfirmasi owner
// ("akan kami proses ya orderannya") ditangani node "Siapkan Order dari Owner".
// Cabang samping setelah "DB Catat Lead Order" (konteks order sudah tersimpan di lead);
// gagal di sini tidak menghentikan balasan.
// Sumber kode untuk node Code "Siapkan Catat Order" (tempel: node scripts/sync-snippets.mjs;
// tes: node tests/order-chat.test.mjs).
//
// Dicatat bila:
// - ada jumlah per ukuran di pesan (atau di konteks_order dari AI), atau
// - hanya total pcs ("jadi 24 pcs ya") dan pesan ini dalam alur order, bukan pertanyaan harga.

// --- parsePesanan: sama persis dengan di catat-order-owner.js ---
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

const lead = $('Siapkan Catat Lead').first().json;
const text = String(lead.p_text || '');
const konteks = String(lead.p_konteks || '');
let items = parsePesanan(text, Boolean(lead.p_order_intent));
// Jumlah per ukuran hanya dihitung bila pesan ini memang alur order (niat order / konteks order),
// atau formatnya jelas daftar ukuran (2 ukuran atau lebih).
if (items.length && !lead.p_order_intent && items.length < 2) items = [];
if (!items.length && lead.p_order_intent) items = parsePesanan(konteks, false);

return [{ json: {
  lengkap: items.length > 0,
  body: {
    p_phone: lead.p_phone,
    p_name: lead.p_name,
    p_items: items,
    p_konteks: konteks,
    p_text: text,
    p_sumber: 'ai',
    p_konfirmasi: false
  }
} }];
