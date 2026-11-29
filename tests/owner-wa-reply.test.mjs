// Tes balas tiket dari WhatsApp owner: "#TKT-XXXXXXXX jawaban" atau "628xxx jawaban".
// Jalankan: node tests/owner-wa-reply.test.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const snippet = (f) => readFileSync(new URL('../workflows/snippets/' + f, import.meta.url), 'utf8');
const workflow = JSON.parse(readFileSync(new URL('../workflows/wa-admin-lengkap.json', import.meta.url), 'utf8'))[0];
const nodes = Object.fromEntries(workflow.nodes.map((n) => [n.name, n]));
const next = (name, out = 0) => (workflow.connections[name]?.main?.[out] || []).map((c) => c.node);

const TICKETS = [
  { ticket_id: 't3', code: 'TKT-CCCC3333', status: 'waiting_owner', customer_phone: '62811100001', customer_name: 'Pelanggan 1' },
  { ticket_id: 't2', code: 'TKT-BBBB2222', status: 'waiting_owner', customer_phone: '62811100001', customer_name: 'Pelanggan 1' },
  { ticket_id: 't1', code: 'TKT-AAAA1111', status: 'resolved', customer_phone: '62822200002', customer_name: 'Pelanggan 2' },
];
const ownerMsg = (text) => ({ json: { phone: '62899', is_owner: true, text, reply_phone_number_id: '555' } });
const prepare = (texts, tickets = TICKETS) => new Function('$input', '$', '$env', snippet('siapkan-balasan-owner-wa.js'))(
  { first: () => ({ json: tickets }) },
  (name) => { assert.equal(name, 'Perintah Owner via WA?'); return { all: () => texts.map(ownerMsg) }; },
  {},
).map((i) => i.json);
const result = (prepared, responses) => new Function('$input', '$', snippet('hasil-balasan-owner-wa.js'))(
  { all: () => responses.map((json) => ({ json })) },
  () => ({ all: () => prepared.map((json) => ({ json })) }),
).map((i) => i.json);
const isCommand = (text, is_owner = true) => {
  const expr = nodes['Perintah Owner via WA?'].parameters.conditions.conditions[0].leftValue.replace(/^=\{\{|\}\}$/g, '');
  return new Function('$json', 'return ' + expr)({ is_owner, text });
};

const cases = [];
const test = (name, fn) => cases.push([name, fn]);

test('pesan owner berbentuk balas tiket masuk alur WA, bukan alur pelanggan', () => {
  for (const t of ['#TKT-BBBB2222 Bisa kak', 'tkt-bbbb2222 bisa', '62811100001 Bisa kak', '+628111234567: ok', '628111234567@s.whatsapp.net siap', '/bantuan']) {
    assert.equal(isCommand(t), true, t);
  }
  for (const t of ['100 pcs berapa?', 'halo', 'harga 50000 kak']) assert.equal(isCommand(t), false, t);
  assert.equal(isCommand('#TKT-BBBB2222 Bisa', false), false, 'pelanggan biasa tidak boleh balas tiket');
});

test('#TKT jawaban: tiket dipakai, jawaban apa adanya', () => {
  const [p] = prepare(['#tkt-bbbb2222 Bisa kak, minimal 24 pcs\nwarna bebas']);
  assert.deepEqual([p.send, p.ticket_code, p.text, p.customer_phone, p.owner_phone, p.reply_phone_number_id],
    [true, 'TKT-BBBB2222', 'Bisa kak, minimal 24 pcs\nwarna bebas', '62811100001', '62899', '555']);
});

test('nomor/chat id pelanggan: tiket terbuka terbaru, dengan catatan bila ada beberapa', () => {
  const [p] = prepare(['62811100001 Siap kak']);
  assert.equal(p.ticket_code, 'TKT-CCCC3333');
  assert.match(p.note, /2 tiket terbuka/);
  const [q] = prepare(['0811100001: Siap kak']);
  assert.equal(q.ticket_code, 'TKT-CCCC3333', 'nomor 08xx dinormalkan ke 628xx');
});

test('tiket selesai / tidak ada / jawaban kosong tidak dikirim, owner diberi tahu', () => {
  const out = prepare(['#TKT-AAAA1111 halo', '#TKT-ZZZZ9999 halo', '62822200002 halo', '#TKT-BBBB2222', '/bantuan']);
  assert.ok(out.every((o) => o.send === false && o.owner_phone === '62899'));
  assert.match(out[0].reply, /sudah selesai/);
  assert.match(out[1].reply, /tidak ditemukan/);
  assert.match(out[2].reply, /Tidak ada tiket terbuka untuk 62822200002/);
  assert.match(out[3].reply, /Jawaban kosong/);
  assert.match(out[4].reply, /#TKT-XXXXXXXX jawaban/);
});

test('konfirmasi ke owner: sukses dan gagal', () => {
  const prepared = prepare(['#TKT-BBBB2222 ok', '62811100001 ok']);
  const [ok, fail] = result(prepared, [
    { ok: true, ticket_code: 'TKT-BBBB2222', customer_phone: '62811100001' },
    { error: 'delivery_failed', message: 'Gagal kirim ke pelanggan: x' },
  ]);
  assert.equal(ok.reply, 'Terkirim ke Pelanggan 1 (62811100001). Tiket #TKT-BBBB2222 selesai.');
  assert.match(fail.reply, /^Gagal kirim jawaban tiket #TKT-CCCC3333: Gagal kirim ke pelanggan/);
  assert.equal(fail.owner_phone, '62899');
  const [unauth] = result(prepared.slice(0, 1), [{ error: 'unauthorized' }]);
  assert.match(unauth.reply, /DASHBOARD_SEND_SECRET/);
});

test('workflow: snippet sinkron dan rangkaian node benar', () => {
  assert.equal(nodes['Siapkan Balasan Owner WA'].parameters.jsCode, snippet('siapkan-balasan-owner-wa.js').trimEnd());
  assert.equal(nodes['Hasil Balasan Owner WA'].parameters.jsCode, snippet('hasil-balasan-owner-wa.js').trimEnd());
  assert.equal(nodes['Abaikan Perintah Owner WA'], undefined);
  assert.deepEqual(next('Perintah Owner via WA?', 0), ['DB Tiket Owner WA']);
  assert.deepEqual(next('Perintah Owner via WA?', 1), ['DB Terima Customer']);
  assert.deepEqual(next('DB Tiket Owner WA'), ['Siapkan Balasan Owner WA']);
  assert.deepEqual(next('Balas Tiket dari WA?', 0), ['Kirim Jawaban lewat Endpoint Owner']);
  assert.deepEqual(next('Balas Tiket dari WA?', 1), ['Konfirmasi ke Owner']);
  assert.deepEqual(next('Kirim Jawaban lewat Endpoint Owner'), ['Hasil Balasan Owner WA']);
  assert.deepEqual(next('Hasil Balasan Owner WA'), ['Konfirmasi ke Owner']);
  assert.equal(nodes['DB Tiket Owner WA'].executeOnce, true);
  const http = nodes['Kirim Jawaban lewat Endpoint Owner'].parameters;
  assert.match(http.url, /webhook\/owner\/command/);
  assert.equal(http.headerParameters.parameters[0].name, 'x-dashboard-secret');
  assert.equal(http.options.response.response.neverError, true);
  assert.match(nodes['Normalisasi dan Verifikasi'].parameters.jsCode, /reply_phone_number_id: String\(value\.metadata\?\.phone_number_id/);
  const compose = readFileSync(new URL('../compose.yaml', import.meta.url), 'utf8');
  assert.match(compose, /N8N_SSRF_ALLOWED_HOSTNAMES: .*\bn8n\b/);
});

let failed = 0;
for (const [name, fn] of cases) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + e.message); }
}
console.log(failed ? failed + ' gagal' : 'semua lulus (' + cases.length + ')');
process.exit(failed ? 1 : 0);
