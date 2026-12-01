// Tes gambar dari admin sebagai referensi desain (bug: pelanggan me-reply gambar contoh jaket varsity
// "samain kaya gini bisa?" tetapi bot tetap minta "kirim file/gambar referensinya"):
// - "Normalisasi dan Verifikasi": id pesan yang di-reply (context.id),
// - "Gabung Konteks Gambar": hasil rpc media_context (null bila database belum dimigrasi),
// - "Siapkan Keputusan AI": gambar_dari_admin + aturan 36,
// - "Parse Keputusan AI": pengaman (tidak minta file desain lagi, tidak kirim ulang gambar, konteks order),
// - wiring: gambar yang dikirim bot/owner dicatat (rpc record_sent_media), konteks gambar dibaca sebelum AI.
// Jalankan: node tests/referensi-gambar.test.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const [workflow] = JSON.parse(readFileSync(new URL('../workflows/wa-admin-lengkap.json', import.meta.url), 'utf8'));
const schemaSql = readFileSync(new URL('../db/001-schema.sql', import.meta.url), 'utf8');
const node = (name) => {
  const found = workflow.nodes.find((n) => n.name === name);
  assert.ok(found, `node "${name}" ada`);
  return found;
};
const code = (name) => node(name).parameters.jsCode;
const targets = (name, output = 0) => (workflow.connections[name]?.main?.[output] || []).map((c) => c.node);
const stub = (nodes) => (name) => {
  if (!(name in nodes)) throw new Error(`node ${name} belum dijalankan`);
  return { first: () => ({ json: nodes[name] }) };
};
const expr = (s) => String(s).replace(/^=\{\{/, '').replace(/\}\}$/, '');

const GAMBAR = { pengirim: 'admin', asset_id: 'jaket-varsity-custom', caption: 'Contoh desain jaket varsity custom yang pernah kami produksi.',
  deskripsi: 'Desain jaket varsity custom badan cream dengan lengan hijau tua', produk: 'jaket/varsity', menit_lalu: 48 };
const ASSET = { content_type: 'image_asset', asset_id: 'jaket-varsity-custom', asset_path: '/home/node/.n8n/storage/knowledge-assets/varsity.jpg',
  mime_type: 'image/jpeg', asset_kind: 'foto', asset_detail: 'contoh_produk', produk: 'jaket/varsity', asset_caption: GAMBAR.caption };
const KNOWLEDGE = [{ content_type: 'chat_qa', auto_reply: true, question: 'Bisa bikin jaket varsity?', answer: 'Bisa kak, jaket varsity custom.' }, ASSET];

const parse = (decision, { message = 'samain kaya gini bisa?', gambar = { dikutip: GAMBAR, terakhir: GAMBAR, pelanggan_membalas_pesan: true }, prep = {}, recent = [] } = {}) => {
  const $ = stub({
    'Hasil Customer': { customer_phone: '6281200000001', message_text: message, orders: [], recent_messages: recent },
    'Siapkan Keputusan AI': { knowledge: KNOWLEDGE, assetRequest: {}, gambarDariAdmin: gambar, ...prep },
  });
  const content = JSON.stringify({ action: 'AUTO_REPLY', confidence: 0.9, reply: '', needs_summary: '', owner_question: '', asset_id: '', followup_tiket_terbuka: false, sapaan: false, opsi: [], konteks_order: '', jenis: 'alur_order', ...decision });
  return new Function('$', '$json', code('Parse Keputusan AI'))($, { choices: [{ finish_reason: 'stop', message: { content } }] })[0].json;
};
const normalize = (message) => {
  const body = { entry: [{ changes: [{ value: { contacts: [{ wa_id: message.from, profile: { name: 'Pelanggan 1' } }], messages: [message] } }] }] };
  return new Function('require', '$input', '$env', code('Normalisasi dan Verifikasi'))(require, { first: () => ({ json: { body, headers: {} } }) }, {}).map((i) => i.json);
};
const gabung = (rpcOut) => new Function('$', '$input', code('Gabung Konteks Gambar'))(
  stub({ 'Hasil Customer': { action: 'classify', customer_phone: '6281200000001', message_text: 'samain kaya gini bisa?' } }),
  { first: () => ({ json: rpcOut }) })[0].json;
const siapkan = (konteksGambar) => {
  const $ = stub({
    'Cari Knowledge Qdrant': { result: { points: [] } },
    'Hasil Customer': { customer_name: 'Pelanggan 1', message_text: 'samain kaya gini bisa?', recent_messages: [], orders: [] },
    'Normalisasi dan Verifikasi': { text: 'samain kaya gini bisa?' },
    ...(konteksGambar === undefined ? {} : { 'Gabung Konteks Gambar': { konteks_gambar: konteksGambar } }),
  });
  const out = new Function('$', '$input', '$env', code('Siapkan Keputusan AI'))($, { first: () => ({ json: { result: { points: [] } } }) }, { OPENROUTER_MODEL: 'x' })[0].json;
  return { out, payload: JSON.parse(out.requestBody.messages[1].content), system: out.requestBody.messages[0].content };
};

const cases = [];
const test = (name, fn) => cases.push([name, fn]);

test('Normalisasi: id pesan yang di-reply pelanggan ikut dibaca', () => {
  const [m] = normalize({ from: '6281200000001', id: 'wamid.in', type: 'text', text: { body: 'samain kaya gini bisa?' }, context: { from: '6285', id: 'wamid.gambar' } });
  assert.equal(m.context_message_id, 'wamid.gambar');
  assert.equal(normalize({ from: '6281200000001', id: 'wamid.in2', type: 'text', text: { body: 'halo' } })[0].context_message_id, '');
});

test('Gabung Konteks Gambar: hasil rpc digabung, database lama (rpc belum ada) -> null tanpa error', () => {
  const ok = gabung({ membalas_pesan: true, gambar_dikutip: GAMBAR, gambar_terakhir: GAMBAR });
  assert.equal(ok.action, 'classify');
  assert.equal(ok.customer_phone, '6281200000001');
  assert.equal(ok.konteks_gambar.gambar_dikutip.asset_id, 'jaket-varsity-custom');
  assert.equal(gabung({ code: 'PGRST202', message: 'Could not find the function bot_api.media_context' }).konteks_gambar, null);
  assert.equal(gabung({}).konteks_gambar, null);
  assert.equal(gabung({}).action, 'classify');
});

test('Siapkan Keputusan AI: gambar_dari_admin dikirim ke model + aturan 36', () => {
  const { payload, system, out } = siapkan({ membalas_pesan: true, gambar_dikutip: { ...GAMBAR, asset_path: '/x.jpg' }, gambar_terakhir: GAMBAR });
  assert.equal(payload.gambar_dari_admin.dikutip.asset_id, 'jaket-varsity-custom');
  assert.equal(payload.gambar_dari_admin.dikutip.asset_path, undefined, 'path file tidak perlu dikirim ke model');
  assert.equal(payload.gambar_dari_admin.pelanggan_membalas_pesan, true);
  assert.equal(out.gambarDariAdmin.dikutip.asset_id, 'jaket-varsity-custom');
  assert.match(system, /36\. GAMBAR DARI ADMIN/);
  assert.match(system, /JANGAN minta kirim file\/gambar desain/);
  assert.match(system, /"Seperti contoh tadi", "Sudah ada desain", "Butuh referensi"/);
  assert.match(system, /kecuali desainnya gambar yang dikirim admin \(aturan 36\)/);
  // tanpa node konteks (workflow lama) atau tanpa gambar: null
  assert.equal(siapkan(undefined).payload.gambar_dari_admin, null);
  assert.equal(siapkan({ membalas_pesan: false, gambar_dikutip: null, gambar_terakhir: null }).payload.gambar_dari_admin, null);
});

test('Parse: bug screenshot, reply gambar varsity + "kirim file/gambar referensinya" -> lanjut order tanpa minta file', () => {
  const r = parse({ reply: 'bisa kak.. kirim file/gambar referensinya ya biar kami cek dulu', jenis: 'alur_order' });
  assert.equal(r.action, 'AUTO_REPLY');
  assert.doesNotMatch(r.reply, /kirim|file/i);
  assert.match(r.reply, /seperti contoh itu/);
  assert.match(r.reply, /jumlah/);
  assert.equal(r.buka_tiket, false, 'tidak buka tiket karena janji "cek dulu" yang sudah dibuang');
  assert.equal(r.selected_asset, null);
  assert.deepEqual(r.options, []);
  assert.equal(r.konteks_order, 'desain: contoh jaket-varsity-custom; produk: jaket varsity');
});

test('Parse: opsi "Sudah ada desain/Butuh referensi" saat me-reply gambar juga diganti', () => {
  const r = parse({ reply: 'Bisa kak, sudah ada desain yang diinginkan?', opsi: ['Sudah ada desain', 'Butuh referensi'] }, { message: 'mau order yang ini kak' });
  assert.deepEqual(r.options, []);
  assert.match(r.reply, /seperti contoh itu/);
});

test('Parse: balasan model yang sudah benar dipertahankan, konteks order diberi desain', () => {
  const r = parse({ reply: 'Bisa kak, desainnya bisa dibuat seperti jaket varsity cream lengan hijau itu.. Untuk bahannya mau pakai apa kak?', konteks_order: 'produk: jaket varsity; jumlah: 24 pcs' });
  assert.match(r.reply, /bahannya/);
  assert.equal(r.konteks_order, 'desain: contoh jaket-varsity-custom; produk: jaket varsity; jumlah: 24 pcs');
});

test('Parse: detail berikutnya menyesuaikan konteks yang sudah diketahui', () => {
  const recent = [{ sender: 'bot', text: 'jumlahnya berapa?', konteks_order: 'produk: jaket varsity; jumlah: 24 pcs; bahan: fleece' }];
  const r = parse({ reply: 'kirim gambar desainnya ya kak' }, { recent });
  assert.match(r.reply, /sablon atau bordir/);
});

test('Parse: gambar yang di-reply tidak dikirim ulang', () => {
  const r = parse({ reply: 'Bisa kak, untuk bahannya mau pakai apa kak?', asset_id: 'jaket-varsity-custom' }, { message: 'samain kaya gini desainnya bisa?' });
  assert.equal(r.selected_asset, null);
});

test('Parse: mengetuk "Seperti contoh tadi" (tanpa quote) memakai gambar terakhir', () => {
  const mo = { pertanyaan: 'Sudah ada desain kak?', pilihan: 'Seperti contoh tadi', konteks: 'contoh tadi: jaket-varsity-custom; produk: jaket varsity' };
  const r = parse({ reply: 'Baik kak, kirim gambar desainnya ya' }, { message: 'Seperti contoh tadi', gambar: { dikutip: null, terakhir: GAMBAR, pelanggan_membalas_pesan: false }, prep: { menjawabOpsi: mo } });
  assert.match(r.reply, /seperti contoh itu/);
  assert.equal(r.konteks_order, 'desain: contoh jaket-varsity-custom; produk: jaket varsity');
});

test('Parse: tanpa gambar dari admin, alur lama tetap (minta file desain)', () => {
  const r = parse({ reply: 'Baik kak, silakan kirim file/gambar desainnya ya', konteks_order: 'sudah ada desain; produk: jaket' }, { message: 'Sudah ada desain', gambar: null });
  assert.match(r.reply, /kirim file\/gambar desainnya/);
  assert.equal(r.konteks_order, 'sudah ada desain; produk: jaket');
  // gambar terakhir ada tapi pelanggan tidak me-reply / memilih: model yang memutuskan (aturan 36b), pengaman diam
  const r2 = parse({ reply: 'Bisa kak, sudah ada desain yang diinginkan?', opsi: ['Seperti contoh tadi', 'Sudah ada desain', 'Butuh referensi'] }, { message: 'mau order kak', gambar: { dikutip: null, terakhir: GAMBAR, pelanggan_membalas_pesan: false } });
  assert.deepEqual(r2.options, ['Seperti contoh tadi', 'Sudah ada desain', 'Butuh referensi']);
});

test('Parse: pelanggan me-reply gambar lalu minta contoh lain, gambar lain tetap boleh dikirim', () => {
  const lain = { ...ASSET, asset_id: 'jaket-varsity-angkatan-navy' };
  const r = parse({ reply: 'Ini contoh lainnya kak', asset_id: 'jaket-varsity-angkatan-navy', jenis: 'jawaban' },
    { message: 'ada contoh lain kak?', prep: { knowledge: [...KNOWLEDGE, lain], assetRequest: { kind: 'foto', produk: ['jaket', 'varsity'], match: lain, kandidat: ['jaket-varsity-angkatan-navy', 'jaket-varsity-custom'] } } });
  assert.equal(r.selected_asset?.asset_id, 'jaket-varsity-angkatan-navy');
});

test('Parse 36b: "mau order" setelah gambar contoh, model pakai opsi 23a biasa -> tombol "Seperti contoh tadi" ditambahkan', () => {
  const r = parse({ reply: 'baik.. bisa kak. sudah ada desain atau butuh referensi?', opsi: ['Sudah ada desain', 'Butuh referensi'] },
    { message: 'mau order kak', gambar: { dikutip: null, terakhir: GAMBAR, pelanggan_membalas_pesan: false } });
  assert.deepEqual(r.options, ['Seperti contoh tadi', 'Sudah ada desain', 'Butuh referensi']);
  assert.equal(r.konteks_order, 'contoh tadi: jaket-varsity-custom; produk: jaket varsity');
  // gambar sudah lebih dari sehari: tidak ditambahkan
  const lama = parse({ reply: 'bisa kak. sudah ada desain atau butuh referensi?', opsi: ['Sudah ada desain', 'Butuh referensi'] },
    { message: 'mau order kak', gambar: { dikutip: null, terakhir: { ...GAMBAR, menit_lalu: 3000 }, pelanggan_membalas_pesan: false } });
  assert.deepEqual(lama.options, ['Sudah ada desain', 'Butuh referensi']);
  // tanpa gambar: alur lama
  assert.deepEqual(parse({ reply: 'bisa kak. sudah ada desain atau butuh referensi?', opsi: ['Sudah ada desain', 'Butuh referensi'] }, { message: 'mau order kak', gambar: null }).options, ['Sudah ada desain', 'Butuh referensi']);
});

test('Parse: 23a ditanyakan tanpa tombol -> opsi standar dipasang (E3)', () => {
  const r = parse({ reply: 'baik.. bisa kak. sudah ada desain atau butuh referensi?', opsi: [] }, { message: 'mau order kak', gambar: null });
  assert.deepEqual(r.options, ['Sudah ada desain', 'Butuh referensi']);
  assert.match(r.reply, /sudah ada desain atau butuh referensi\?/);
  // dengan gambar contoh baru dikirim: tombol contoh juga muncul
  const g = parse({ reply: 'bisa kak. sudah ada desain atau butuh referensi?', opsi: [] }, { message: 'mau order kak', gambar: { dikutip: null, terakhir: GAMBAR, pelanggan_membalas_pesan: false } });
  assert.deepEqual(g.options, ['Seperti contoh tadi', 'Sudah ada desain', 'Butuh referensi']);
});

test('Parse: pilihan desain ditulis di teks tanpa opsi setelah gambar contoh -> tiga tombol', () => {
  const r = parse({ reply: 'baik.. mau pakai contoh jaket varsity tadi, sudah punya desain sendiri, atau butuh referensi?', opsi: [] },
    { message: 'oke kak saya mau order', gambar: { dikutip: null, terakhir: GAMBAR, pelanggan_membalas_pesan: false } });
  assert.deepEqual(r.options, ['Seperti contoh tadi', 'Sudah ada desain', 'Butuh referensi']);
  assert.match(r.konteks_order, /^contoh tadi: jaket-varsity-custom/);
});

test('Parse: konteks desain diseragamkan jadi "desain: contoh <asset_id>"', () => {
  const quote = parse({ reply: 'baik.. desainnya bisa dibuat seperti contoh itu. bahan kain mau apa kak?', konteks_order: 'desain: gambar dari admin; produk: jaket; model: varsity' });
  assert.equal(quote.konteks_order, 'desain: contoh jaket-varsity-custom; produk: jaket; model: varsity');
  const ketik = parse({ reply: 'baik kak, bisa. bahan kainnya mau apa kak?', konteks_order: 'desain: jaket-varsity-custom; produk: jaket' },
    { message: 'yang seperti contoh tadi aja kak', gambar: { dikutip: null, terakhir: GAMBAR, pelanggan_membalas_pesan: false } });
  assert.equal(ketik.konteks_order, 'desain: contoh jaket-varsity-custom; produk: jaket');
  const puji = parse({ reply: 'baik.. bahan jaketnya mau pakai apa kak?', konteks_order: 'desain: gambar dari admin; produk: jaket' },
    { message: 'oke bagus, boleh saya order ya', gambar: { dikutip: null, terakhir: GAMBAR, pelanggan_membalas_pesan: false } });
  assert.equal(puji.konteks_order, 'desain: contoh jaket-varsity-custom; produk: jaket');
});

test('wiring: konteks gambar dibaca sebelum AI, gagal tidak menghentikan alur', () => {
  assert.deepEqual(targets('Hasil Customer'), ['DB Konteks Gambar']);
  assert.deepEqual(targets('DB Konteks Gambar'), ['Gabung Konteks Gambar']);
  assert.deepEqual(targets('Gabung Konteks Gambar'), ['Perlu Klasifikasi?']);
  for (const n of ['DB Konteks Gambar', 'DB Catat Gambar Terkirim', 'DB Catat Gambar Owner']) {
    assert.equal(node(n).onError, 'continueRegularOutput', n);
    assert.equal(node(n).parameters.options.response.response.neverError, true, n);
  }
  assert.match(node('DB Konteks Gambar').parameters.url, /\/rpc\/media_context/);
  const body = new Function('$', '$json', 'return ' + expr(node('DB Konteks Gambar').parameters.jsonBody))(
    stub({ 'Normalisasi dan Verifikasi': { phone: '6281200000001', context_message_id: 'wamid.gambar' } }), { customer_phone: '6281200000001' });
  assert.deepEqual(JSON.parse(body), { p_phone: '6281200000001', p_context_id: 'wamid.gambar' });
  // Embedding: caption gambar yang di-reply ikut dicari supaya knowledge produk itu ketemu
  const emb = new Function('$', '$json', '$env', 'return ' + expr(node('Embedding Pertanyaan').parameters.jsonBody))(
    stub({ 'Normalisasi dan Verifikasi': {} }), { message_text: 'samain kaya gini bisa?', recent_messages: [], konteks_gambar: { gambar_dikutip: GAMBAR } }, { OPENROUTER_EMBEDDING_MODEL: 'e' });
  assert.ok(JSON.parse(emb).input.some((t) => /jaket varsity/.test(t) && /samain/.test(t)));
});

test('wiring: gambar yang dikirim bot dan owner dicatat dengan id pesan WhatsApp', () => {
  assert.deepEqual(targets('Kirim Aset Gambar'), ['DB Catat Gambar Terkirim']);
  assert.ok(targets('Kirim Gambar Owner').includes('DB Catat Gambar Owner'));
  assert.match(node('DB Catat Gambar Terkirim').parameters.url, /\/rpc\/record_sent_media/);
  const bot = JSON.parse(new Function('$', '$json', 'return ' + expr(node('DB Catat Gambar Terkirim').parameters.jsonBody))(
    stub({ 'Gabungkan Aset Keputusan': { customer_phone: '6281200000001', selected_asset: { ...ASSET, asset_description: 'desc' } } }),
    { messaging_product: 'whatsapp', messages: [{ id: 'wamid.keluar' }] }));
  assert.deepEqual(bot, { p_phone: '6281200000001', p_wa_message_id: 'wamid.keluar', p_sender: 'bot', p_asset_id: 'jaket-varsity-custom',
    p_asset_path: ASSET.asset_path, p_caption: GAMBAR.caption, p_description: 'desc', p_produk: 'jaket/varsity' });
  const owner = JSON.parse(new Function('$', '$json', 'return ' + expr(node('DB Catat Gambar Owner').parameters.jsonBody))(
    stub({ 'Siapkan Kirim Jawaban': { customer_phone: '6281200000001', image_file: '/home/node/.n8n/storage/owner-replies/a.jpg', caption: 'yang ini kak', text: 'yang ini kak' } }),
    { messages: [{ id: 'wamid.owner' }] }));
  assert.equal(owner.p_sender, 'owner');
  assert.equal(owner.p_asset_path, 'owner-replies/a.jpg');
  assert.equal(owner.p_wa_message_id, 'wamid.owner');
});

test('skema: tabel bot.sent_media + rpc record_sent_media dan media_context', () => {
  assert.match(schemaSql, /CREATE TABLE IF NOT EXISTS bot\.sent_media/);
  assert.match(schemaSql, /FUNCTION bot_api\.record_sent_media\(/);
  assert.match(schemaSql, /FUNCTION bot_api\.media_context\(p_phone text, p_context_id text DEFAULT NULL\)/);
  assert.ok(schemaSql.indexOf('bot_api.media_context') < schemaSql.indexOf('GRANT EXECUTE ON ALL FUNCTIONS'), 'dibuat sebelum GRANT');
});

let failed = 0;
for (const [name, fn] of cases) {
  try { fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 3).join('\n     ')}`); }
}
process.exit(failed ? 1 : 0);
