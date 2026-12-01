// Tes pesanan lengkap dari chat -> bot.orders (tanpa n8n):
// - "Siapkan Catat Order" (cabang samping setelah DB Catat Lead Order): jumlah per ukuran dari pesan pelanggan,
// - "Siapkan Order dari Owner" (cabang samping setelah Hasil Tiket Selesai): balasan owner yang mengonfirmasi order,
// - sambungan workflow. Tes SQL rpc catat_order_chat dijalankan manual di Postgres (lihat docs/ORDER-CHAT.md).
// Jalankan: node tests/order-chat.test.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const [main] = JSON.parse(read('../workflows/wa-admin-lengkap.json'));
const node = (name) => {
  const found = main.nodes.find((n) => n.name === name);
  assert.ok(found, `node "${name}" ada`);
  return found;
};
const targets = (name, output = 0) => (main.connections[name]?.main?.[output] || []).map((c) => c.node);
const snippet = { chat: read('../workflows/snippets/catat-order-chat.js'), owner: read('../workflows/snippets/catat-order-owner.js') };
const run = (src, names, values) => new Function(...names, src)(...values);

const catatChat = (text, { intent = false, konteks = '' } = {}) => run(snippet.chat, ['$'], [
  (name) => ({ first: () => ({ json: name === 'Siapkan Catat Lead'
    ? { p_phone: '6281200000001', p_name: 'Pelanggan 1', p_text: text, p_order_intent: intent, p_konteks: konteks } : {} }) }),
])[0].json;
const catatOwner = (answer, question = '') => run(snippet.owner, ['$input'], [
  { first: () => ({ json: { ticket_id: 't1', customer_phone: '6281200000001', question, answer } }) },
])[0].json;

const cases = [];
const test = (name, fn) => cases.push([name, fn]);

test('isi node sama dengan snippet; parsePesanan sama di kedua snippet', () => {
  assert.equal(node('Siapkan Catat Order').parameters.jsCode, snippet.chat.trim());
  assert.equal(node('Siapkan Order dari Owner').parameters.jsCode, snippet.owner.trim());
  const fn = (s) => s.slice(s.indexOf('function parsePesanan'), s.indexOf('// --- akhir parsePesanan'));
  assert.equal(fn(snippet.chat), fn(snippet.owner));
});

test('sambungan: cabang samping, gagal tidak menghentikan balasan', () => {
  assert.deepEqual(targets('DB Catat Lead Order'), ['Siapkan Catat Order']);
  assert.deepEqual(targets('Siapkan Catat Order'), ['Pesanan Lengkap?']);
  assert.deepEqual(targets('Pesanan Lengkap?'), ['DB Catat Order Chat']);
  assert.deepEqual(targets('Pesanan Lengkap?', 1), []);
  assert.deepEqual(targets('Hasil Tiket Selesai'), ['Embedding Jawaban Owner', 'Siapkan Order dari Owner']);
  assert.deepEqual(targets('Siapkan Order dari Owner'), ['Catat Order Owner?']);
  assert.deepEqual(targets('Catat Order Owner?'), ['DB Catat Order Owner']);
  for (const n of ['DB Catat Order Chat', 'DB Catat Order Owner']) {
    assert.match(node(n).parameters.url, /\/rpc\/catat_order_chat/);
    assert.equal(node(n).parameters.jsonBody, '={{ JSON.stringify($json.body) }}');
    assert.equal(node(n).parameters.options.response.response.neverError, true);
    assert.equal(node(n).onError, 'continueRegularOutput');
  }
  assert.equal(node('Siapkan Catat Order').onError, 'continueRegularOutput');
  assert.equal(node('Siapkan Order dari Owner').onError, 'continueRegularOutput');
});

test('contoh Joe: jumlah per ukuran setelah pertanyaan jumlah dicatat (walau AI eskalasi)', () => {
  const r = catatChat('S: 5 pcs\nM: 3 pcs\nL: 2 pcs\nXL: 10 pcs');
  assert.equal(r.lengkap, true);
  assert.deepEqual(r.body.p_items, [{ ukuran: 'S', qty: 5 }, { ukuran: 'M', qty: 3 }, { ukuran: 'L', qty: 2 }, { ukuran: 'XL', qty: 10 }]);
  assert.equal(r.body.p_sumber, 'ai');
  assert.equal(r.body.p_konfirmasi, false);
  assert.deepEqual(Object.keys(r.body).sort(), ['p_items', 'p_konfirmasi', 'p_konteks', 'p_name', 'p_phone', 'p_sumber', 'p_text']);
});

test('berbagai format jumlah per ukuran', () => {
  const items = (t, o) => catatChat(t, o).body.p_items;
  assert.deepEqual(items('S 5, M 3, xl 10pcs'), [{ ukuran: 'S', qty: 5 }, { ukuran: 'M', qty: 3 }, { ukuran: 'XL', qty: 10 }]);
  assert.deepEqual(items('5 pcs S, 3 M'), [{ ukuran: 'S', qty: 5 }, { ukuran: 'M', qty: 3 }]);
  assert.deepEqual(items('uk M = 12\nuk 2XL - 4'), [{ ukuran: 'M', qty: 12 }, { ukuran: '2XL', qty: 4 }]);
  assert.deepEqual(items('*L*: 7 pcs, *XXL*: 3 pcs'), [{ ukuran: 'L', qty: 7 }, { ukuran: 'XXL', qty: 3 }]);
  assert.deepEqual(items('saya mau 10 pcs ukuran L', { intent: true }), [{ ukuran: 'L', qty: 10 }]);
  assert.deepEqual(items('jadi 2 lusin ya kak', { intent: true }), [{ ukuran: '', qty: 24 }]);
});

test('bukan pesanan: harga, pertanyaan jumlah, chat biasa', () => {
  for (const [t, o] of [
    ['uk S, M : 65rb', {}], ['S 65.000, M 70 ribu', {}], ['kalau 24 pcs berapa?', { intent: true }],
    ['minimal order 12 pcs ya?', { intent: true }], ['jam 5 sore bisa ambil?', {}], ['oke kak makasih', { intent: true }],
    ['XL 10', {}], // satu ukuran tanpa alur order: tidak dicatat
  ]) assert.equal(catatChat(t, o).lengkap, false, t);
});

test('jumlah di konteks_order AI dipakai bila pesan alur order tidak memuat angka', () => {
  const r = catatChat('iya itu kak', { intent: true, konteks: 'desain: contoh jkt-01; produk: jaket; jumlah: S5 M3' });
  assert.deepEqual(r.body.p_items, [{ ukuran: 'S', qty: 5 }, { ukuran: 'M', qty: 3 }]);
  assert.equal(catatChat('iya itu kak', { konteks: 'jumlah: S5 M3' }).lengkap, false);
});

test('owner mengonfirmasi order dari dashboard / WA', () => {
  for (const a of ['Oke kak, akan kami proses ya orderannya, terima kasih', 'siap kak, pesanannya kami catat', 'baik kak, kami kerjakan ya',
    'Oke kak orderannya sudah kami terima', 'deal ya kak, lanjut produksi']) {
    const r = catatOwner(a, 'S: 5 pcs\nM: 3 pcs');
    assert.equal(r.catat, true, a);
    assert.equal(r.body.p_konfirmasi, true, a);
    assert.equal(r.body.p_sumber, 'owner');
    assert.deepEqual(r.body.p_items, [{ ukuran: 'S', qty: 5 }, { ukuran: 'M', qty: 3 }], a);
  }
  // Konfirmasi tanpa jumlah di tiket: tetap dikirim (order chat yang sudah tercatat jadi "dikonfirmasi")
  const r = catatOwner('Oke kak, akan kami proses ya', 'desainnya bisa seperti contoh?');
  assert.equal(r.catat, true);
  assert.deepEqual(r.body.p_items, []);
  assert.equal(r.body.p_text, 'Oke kak, akan kami proses ya');
});

test('balasan owner yang bukan konfirmasi', () => {
  for (const a of ['maaf kak, belum bisa diproses minggu ini', 'tidak bisa diproses kak, bahan habis', 'mau langsung diproses kak?', 'harganya 85rb/pcs kak']) {
    const r = catatOwner(a, 'kapan bisa jadi?');
    assert.equal(r.body.p_konfirmasi, false, a);
    assert.equal(r.catat, false, a);
  }
  assert.equal(catatOwner('maaf kak belum bisa diproses', 'S: 5 pcs, M: 3 pcs').catat, false);
  // Bukan konfirmasi tapi tiket berisi jumlah per ukuran: tetap dicatat sebagai order baru
  const r = catatOwner('totalnya kami hitung dulu ya kak', 'S: 5 pcs, M: 3 pcs');
  assert.equal(r.catat, true);
  assert.equal(r.body.p_konfirmasi, false);
  // Harga di balasan owner tidak dibaca sebagai jumlah
  assert.deepEqual(catatOwner('uk S, M : 65rb, L 70.000 ya kak, kami proses', 'S: 5 pcs').body.p_items, [{ ukuran: 'S', qty: 5 }]);
});

let failed = 0;
for (const [name, fn] of cases) {
  try { fn(); console.log(`ok   ${name}`); } catch (err) { failed += 1; console.log(`GAGAL ${name}\n     ${err.message}`); }
}
console.log(`\n${cases.length - failed}/${cases.length} lulus`);
process.exit(failed ? 1 : 0);
