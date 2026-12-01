// Tes balas tiket dengan gambar dari dashboard (owner/command, field image_path).
// Jalankan: node tests/owner-reply-image.test.mjs
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { resolveReplyImage, parseOwnerAnswer, ReplyImageError } from '../dashboard/reply-image.mjs';

const require = createRequire(import.meta.url);
const snippet = (f) => readFileSync(new URL('../workflows/snippets/' + f, import.meta.url), 'utf8');
const SECRET = 'rahasia-dashboard';
const validate = (body) => new Function('$json', '$env', 'require', snippet('validasi-perintah-owner.js'))(
  { headers: { 'x-dashboard-secret': SECRET }, body }, { DASHBOARD_SEND_SECRET: SECRET }, require)[0].json;
const prepare = (owner_answer) => new Function('$input', snippet('siapkan-kirim-jawaban.js'))(
  { first: () => ({ json: { ticket_id: 'id-1', ticket_code: 'TKT-ABCD1234', customer_phone: '+62 812-0000', owner_answer } }) })[0].json;
// Simulasi receive_owner: '#TKT-XXXXXXXX jawaban' -> owner_answer
const stored = (ownerText) => ownerText.match(/^#?(TKT-[A-Za-z0-9]{8})\s+([\s\S]+)$/)[2].trim();

const workflow = JSON.parse(readFileSync(new URL('../workflows/wa-admin-lengkap.json', import.meta.url), 'utf8'))[0];
const nodes = Object.fromEntries(workflow.nodes.map((n) => [n.name, n]));
const next = (name, out = 0) => (workflow.connections[name]?.main?.[out] || []).map((c) => c.node);

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const JPG = Buffer.from('ffd8ffe000104a464946', 'hex');

const cases = [];
const test = (name, fn) => cases.push([name, fn]);

test('balasan teks saja tidak berubah', () => {
  const v = validate({ action: 'reply', ticket_code: 'tkt-abcd1234', text: 'Bisa kak' });
  assert.equal(v.owner_text, '#TKT-ABCD1234 Bisa kak');
  const p = prepare(stored(v.owner_text));
  assert.deepEqual([p.text, p.has_image, p.send_text, p.customer_phone], ['Bisa kak', false, true, '628120000']);
});

test('gambar + teks: teks jadi caption, tidak dikirim terpisah', () => {
  const v = validate({ action: 'reply', ticket_code: 'TKT-ABCD1234', text: 'Ini contohnya kak\nwarna navy', image_path: 'owner-replies/TKT-ABCD1234-1-foto.jpg' });
  assert.equal(v.owner_text, '#TKT-ABCD1234 [Gambar: owner-replies/TKT-ABCD1234-1-foto.jpg]\nIni contohnya kak\nwarna navy');
  const p = prepare(stored(v.owner_text));
  assert.equal(p.has_image, true);
  assert.equal(p.image_file, '/home/node/.n8n/storage/owner-replies/TKT-ABCD1234-1-foto.jpg');
  assert.equal(p.image_name, 'TKT-ABCD1234-1-foto.jpg');
  assert.equal(p.image_mime, 'image/jpeg');
  assert.equal(p.caption, 'Ini contohnya kak\nwarna navy');
  assert.equal(p.send_text, false);
});

test('gambar saja (aset knowledge PNG) boleh tanpa teks', () => {
  const v = validate({ action: 'reply', ticket_code: 'TKT-ABCD1234', text: '', image_path: 'size-chart jaket.png' });
  assert.equal(v.ok, true);
  const p = prepare(stored(v.owner_text));
  assert.deepEqual([p.text, p.caption, p.send_text, p.image_mime], ['', '', false, 'image/png']);
});

test('teks lebih dari 1024 karakter dikirim terpisah setelah gambar', () => {
  const long = 'a'.repeat(1100);
  const p = prepare('[Gambar: x.jpg]\n' + long);
  assert.deepEqual([p.caption, p.send_text, p.text.length], ['', true, 1100]);
});

test('path gambar ditolak bila bukan JPG/PNG di storage', () => {
  for (const image_path of ['../config', '/etc/passwd.jpg', 'owner-replies/../../x.jpg', 'a.webp', 'sub/dir/a.jpg']) {
    const v = validate({ action: 'reply', ticket_code: 'TKT-ABCD1234', text: 'x', image_path });
    assert.equal(v.ok, false, image_path);
  }
  assert.equal(validate({ action: 'reply', ticket_code: 'TKT-ABCD1234', text: '' }).ok, false, 'teks dan gambar kosong');
});

test('dashboard: parse jawaban owner bergambar', () => {
  assert.deepEqual(parseOwnerAnswer('[Gambar: a.jpg]\nhalo'), { image: 'a.jpg', text: 'halo' });
  assert.deepEqual(parseOwnerAnswer('halo'), { image: '', text: 'halo' });
});

test('dashboard: upload disimpan ke storage/owner-replies, aset dicek ada', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reply-img-'));
  writeFileSync(join(dir, 'size chart.png'), PNG);
  writeFileSync(join(dir, 'logo.webp'), PNG);
  assert.equal(await resolveReplyImage(null, { storageDir: dir }), '');
  assert.equal(await resolveReplyImage({ path: 'size chart.png' }, { storageDir: dir }), 'size chart.png');
  await assert.rejects(resolveReplyImage({ path: 'tidak-ada.jpg' }, { storageDir: dir }), ReplyImageError);
  await assert.rejects(resolveReplyImage({ path: 'logo.webp' }, { storageDir: dir }), ReplyImageError);
  await assert.rejects(resolveReplyImage({ path: '../x.jpg' }, { storageDir: dir }), ReplyImageError);
  const rel = await resolveReplyImage({ upload: { name: 'Foto Kaos (1).jpeg', data: 'data:image/jpeg;base64,' + JPG.toString('base64') } },
    { storageDir: dir, ticketCode: 'TKT-ABCD1234', now: new Date('2026-11-29T05:00:00Z') });
  assert.equal(rel, 'owner-replies/TKT-ABCD1234-20261129050000-Foto-Kaos-(1).jpg');
  assert.deepEqual(readdirSync(join(dir, 'owner-replies')), ['TKT-ABCD1234-20261129050000-Foto-Kaos-(1).jpg']);
  // Hasil upload lolos validasi n8n
  assert.equal(validate({ action: 'reply', ticket_code: 'TKT-ABCD1234', text: '', image_path: rel }).ok, true);
  await assert.rejects(resolveReplyImage({ upload: { name: 'a.gif', data: Buffer.from('GIF89a').toString('base64') } }, { storageDir: dir }), ReplyImageError);
  await assert.rejects(resolveReplyImage({ upload: { name: 'big.jpg', data: Buffer.concat([JPG, Buffer.alloc(5 * 1024 * 1024)]).toString('base64') } }, { storageDir: dir }), ReplyImageError);
});

test('workflow: gambar dikirim dulu lewat nomor bisnis, lalu teks bila perlu, gagal -> tiket tetap terbuka', () => {
  assert.equal(nodes['Validasi Perintah Owner'].parameters.jsCode, snippet('validasi-perintah-owner.js').trimEnd());
  assert.equal(nodes['Siapkan Kirim Jawaban'].parameters.jsCode, snippet('siapkan-kirim-jawaban.js').trimEnd());
  assert.deepEqual(next('Siapkan Kirim Jawaban'), ['Ada Gambar Owner?']);
  assert.deepEqual([next('Ada Gambar Owner?', 0), next('Ada Gambar Owner?', 1)], [['Baca Gambar Owner'], ['Teruskan Jawaban Owner']]);
  assert.deepEqual([next('Baca Gambar Owner', 0), next('Baca Gambar Owner', 1)], [['Kirim Gambar Owner'], ['Jawab Gagal Kirim']]);
  assert.deepEqual([next('Kirim Gambar Owner', 0), next('Kirim Gambar Owner', 1)], [['Perlu Teks Terpisah?', 'DB Catat Gambar Owner'], ['Jawab Gagal Kirim']]);
  assert.deepEqual([next('Perlu Teks Terpisah?', 0), next('Perlu Teks Terpisah?', 1)], [['Teruskan Jawaban Owner'], ['Selesaikan Tiket']]);
  const img = nodes['Kirim Gambar Owner'];
  assert.equal(img.parameters.phoneNumberId, nodes['Kirim Aset Gambar'].parameters.phoneNumberId, 'nomor bisnis');
  assert.equal(nodes['Teruskan Jawaban Owner'].parameters.phoneNumberId, img.parameters.phoneNumberId);
  assert.equal(img.parameters.messageType, 'image');
  assert.equal(img.onError, 'continueErrorOutput');
  assert.equal(nodes['Baca Gambar Owner'].onError, 'continueErrorOutput');
  assert.match(nodes['Teruskan Jawaban Owner'].parameters.textBody, /Siapkan Kirim Jawaban/);
  assert.match(nodes['Jawab Tiket Terkirim'].parameters.responseBody, /isExecuted/);
  assert.match(nodes['Point Jawaban Owner'].parameters.jsCode, /\[Gambar: /, 'penanda gambar tidak masuk knowledge');
});

test('workflow: penanda gambar dibuang sebelum disimpan ke knowledge', () => {
  const code = nodes['Point Jawaban Owner'].parameters.jsCode;
  const run = (answer) => new Function('$', '$json', code)(() => ({ first: () => ({ json: { ticket_id: 't', question: 'Q', answer, source: 's', ticket_code: 'c' } }) }), { data: [{ embedding: [1] }] })[0].json;
  assert.equal(run('[Gambar: a.jpg]').skip, true);
  assert.equal(run('[Gambar: a.jpg]\nIni kak').points[0].payload.answer, 'Ini kak');
  assert.equal(run('Biasa').points[0].payload.answer, 'Biasa');
});

let failed = 0;
for (const [name, fn] of cases) {
  try { await fn(); console.log('ok   ' + name); } catch (err) { failed++; console.log('FAIL ' + name + '\n     ' + err.message); }
}
console.log(`\n${cases.length - failed}/${cases.length} lulus`);
process.exit(failed ? 1 : 0);
