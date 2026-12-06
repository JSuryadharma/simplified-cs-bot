// Tes integrasi SPK aplikasi SaViOr (tanpa n8n/database):
// - workflow "Sinkron SPK ke Knowledge": jadwal harian -> rpc spk_knowledge -> dokumen contoh_projek -> embedding
//   -> upsert Qdrant -> hapus point savior_spk lama; gagal baca (izin belum ada) = knowledge lama tidak dihapus,
// - "Bangun Knowledge SPK": pengelompokan, id tetap, tidak ada data pelanggan di Qdrant,
// - receive_customer -> projek_savior (progress per pelanggan dibaca langsung, tidak lewat Qdrant),
// - prompt (aturan 16-18) dan pengaman: projek lewat deadline yang ditanyakan membuka tiket owner.
// Jalankan: node tests/spk-knowledge.test.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const [spkWf] = JSON.parse(read('../workflows/sinkron-spk-knowledge.json'));
const [main] = JSON.parse(read('../workflows/wa-admin-lengkap.json'));
const schema = read('../db/001-schema.sql');
const grant = read('../scripts/db-grant-savior.sh');
const makefile = read('../Makefile');
const snippet = read('../workflows/snippets/spk-ke-knowledge.js');
const node = (wf, name) => {
  const found = wf.nodes.find((n) => n.name === name);
  assert.ok(found, `node "${name}" ada`);
  return found;
};
const targets = (wf, name, output = 0) => (wf.connections[name]?.main?.[output] || []).map((c) => c.node);
const stub = (nodes) => (name) => {
  if (!(name in nodes)) throw new Error(`node ${name} belum dijalankan`);
  return { first: () => ({ json: nodes[name] }) };
};
const bangun = (rpcOut) => new Function('require', '$input', snippet)(require, { first: () => ({ json: rpcOut }) })[0].json;

const ITEMS = [
  { spk_id: 1, jenis_order: 'Kaos', model: 'Oblong lengan pendek', bahan: 'Cotton Combed 30s', warna: 'Hitam', sablon: 'DTF', posisi_sablon: 'Dada kiri, Punggung', ukuran: ['M', 'L'], qty: 48, selesai: false, bulan: '2026-12',
    // Field yang tidak boleh terbawa walau rpc mengirimnya
    customer: 'Pelanggan Rahasia', title: 'Kaos HUT RT 05 Pak Budi', labelMerk: 'BRAND RAHASIA', designNotes: 'logo Pak Budi', whatsapp: '081234567890' },
  { spk_id: 3, jenis_order: 'kaos', model: 'oblong lengan pendek', bahan: 'cotton combed 30s', warna: 'Putih, Hitam', sablon: 'dtf', ukuran: ['S', 'M'], qty: 20, selesai: true, bulan: '2026-10' },
  { spk_id: 2, jenis_order: 'Jaket Varsity', model: 'Varsity', bahan: 'Fleece', warna: 'Navy', sablon: 'Bordir', ukuran: ['L'], qty: 30, selesai: false, bulan: '2026-11' },
  { spk_id: 4, jenis_order: '', model: '', bahan: 'Drill' },
];

test('isi node "Bangun Knowledge SPK" sama dengan snippet', () => {
  assert.equal(node(spkWf, 'Bangun Knowledge SPK').parameters.jsCode, snippet.trim());
});

test('workflow sinkron: jadwal harian 01.00 dan alurnya', () => {
  assert.equal(spkWf.id, 'sinkron-spk-knowledge');
  assert.equal(spkWf.settings.timezone, 'Asia/Jakarta');
  assert.equal(node(spkWf, 'Setiap Hari 01.00').parameters.rule.interval[0].expression, '0 1 * * *');
  assert.deepEqual(targets(spkWf, 'Setiap Hari 01.00'), ['DB Data SPK']);
  assert.deepEqual(targets(spkWf, 'Jalankan Manual'), ['DB Data SPK']);
  assert.match(node(spkWf, 'DB Data SPK').parameters.url, /\/rpc\/spk_knowledge/);
  assert.deepEqual(targets(spkWf, 'DB Data SPK'), ['Bangun Knowledge SPK']);
  assert.deepEqual(targets(spkWf, 'Data SPK Terbaca?', 0), ['Ada Dokumen SPK?']);
  assert.deepEqual(targets(spkWf, 'Data SPK Terbaca?', 1), ['Gagal Baca SPK'], 'gagal baca berhenti dengan error, tidak menghapus knowledge');
  assert.equal(node(spkWf, 'Gagal Baca SPK').type, 'n8n-nodes-base.stopAndError');
  assert.deepEqual(targets(spkWf, 'Ada Dokumen SPK?', 0), ['Embedding Knowledge SPK']);
  assert.deepEqual(targets(spkWf, 'Ada Dokumen SPK?', 1), ['Hapus Knowledge SPK Lama']);
  assert.deepEqual(targets(spkWf, 'Embedding Knowledge SPK'), ['Ambil Waktu SPK Lama']);
  assert.deepEqual(targets(spkWf, 'Ambil Waktu SPK Lama'), ['Buat Points SPK']);
  assert.deepEqual(targets(spkWf, 'Buat Points SPK'), ['Upsert Knowledge SPK']);
  assert.deepEqual(targets(spkWf, 'Upsert Knowledge SPK'), ['Hapus Knowledge SPK Lama']);
  const hapus = node(spkWf, 'Hapus Knowledge SPK Lama').parameters.jsonBody;
  assert.match(hapus, /key: 'source', match: \{ value: 'savior_spk' \}/, 'hanya point dari sinkron SPK yang bisa terhapus');
  assert.match(hapus, /must_not: .*has_id/);
  assert.match(makefile, /import:workflow --input=\/\$\(SPK_FILE\)/, 'make import ikut mengimpor workflow sinkron SPK');
  assert.match(makefile, /^db-grant-savior:/m);
});

test('dokumen contoh_projek: dikelompokkan, id tetap, tanpa data pelanggan', () => {
  const out = bangun({ ok: true, items: ITEMS });
  assert.equal(out.ok, true);
  assert.equal(out.spk, 4);
  assert.equal(out.docs.length, 2, 'kaos oblong cotton combed DTF (2 SPK, beda huruf besar) jadi satu, jaket satu, tanpa jenis dilewati');
  const kaos = out.docs[0];
  assert.match(kaos.id, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(kaos.payload.content_type, 'contoh_projek');
  assert.equal(kaos.payload.source, 'savior_spk');
  assert.equal(kaos.payload.produk, 'kaos');
  assert.deepEqual(kaos.payload.products, ['kaos']);
  assert.equal(kaos.payload.jumlah_projek, 2);
  assert.match(kaos.text, /Contoh projek yang pernah dikerjakan SaViOr: Kaos, model Oblong lengan pendek, bahan Cotton Combed 30s, sablon DTF\./);
  assert.match(kaos.text, /Warna yang pernah dibuat: Hitam, Putih\./);
  assert.match(kaos.text, /Ukuran yang pernah dibuat: M, L, S\./);
  assert.match(kaos.text, /Sudah dikerjakan 2 projek \(1 selesai\), 20 sampai 48 pcs per projek, terakhir Desember 2026\./);
  assert.equal(out.docs[1].payload.produk, 'jaket');
  assert.match(out.docs[1].text, /Jaket Varsity, bahan Fleece, Bordir\./);
  const semua = JSON.stringify(out);
  for (const rahasia of ['Rahasia', 'RAHASIA', 'Budi', 'RT 05', '0812', 'spk_id']) assert.ok(!semua.includes(rahasia), `"${rahasia}" tidak ikut ke Qdrant`);
  assert.deepEqual(bangun({ ok: true, items: [...ITEMS].reverse() }).ids.sort(), out.ids.sort(), 'id sama walau urutan berubah (sinkron ulang menimpa)');
  assert.deepEqual(out.texts, out.docs.map((d) => d.text));
});

test('rpc gagal / izin belum ada: ok=false, tidak ada id (knowledge lama aman)', () => {
  for (const rpc of [{ ok: false, error: 'permission denied for table production_spk', items: [] }, { message: 'db-api down' }, [{ ok: false }]]) {
    const out = bangun(rpc);
    assert.equal(out.ok, false);
    assert.deepEqual(out.ids, []);
  }
  assert.deepEqual(bangun({ ok: true, items: [] }).docs, [], 'tanpa SPK: dokumen kosong (point savior_spk lama dihapus)');
});

test('database: projek_savior per nomor WhatsApp di receive_customer; izin baca hanya kolom yang dipakai', () => {
  assert.match(schema, /CREATE OR REPLACE FUNCTION bot\.projek_savior\(p_phone text\)/);
  assert.match(schema, /'projek_savior', bot\.projek_savior\(v_phone\)/);
  assert.match(schema, /WHERE bot\.phone_wa\(i\.whatsapp\) = v_phone/);
  assert.match(schema, /CREATE OR REPLACE FUNCTION bot_api\.spk_knowledge\(p_bulan integer DEFAULT 24\)/);
  // spk_knowledge (terbuka lewat PostgREST) tidak membaca tabel invoices / nama pelanggan
  const spkFn = schema.slice(schema.indexOf('FUNCTION bot_api.spk_knowledge'), schema.indexOf('GRANT USAGE ON SCHEMA bot_api'));
  assert.ok(!/invoices|customer_name|whatsapp|title/.test(spkFn));
  assert.match(schema, /EXCEPTION WHEN undefined_table OR undefined_column OR insufficient_privilege THEN\s+RETURN '\[\]'::jsonb;/, 'tanpa izin/tabel SaViOr bot tetap jalan');
  assert.match(grant, /GRANT SELECT \(%s\) ON public\.%I/);
  assert.match(grant, /'invoices', 'id, invoice_no, whatsapp'/);
  assert.ok(!/total|delivery_address|customer_name|salary|amount/.test(grant.split('VALUES')[1].split('AS t(')[0]), 'kolom sensitif tidak diberi izin');
  const phone = (s) => { const d = String(s).replace(/\D/g, ''); return d.startsWith('0') ? '62' + d.slice(1) : d.startsWith('8') ? '62' + d : d; };
  assert.equal(phone('0812-3456-7890'), '6281234567890');
  assert.match(schema, /WHEN d LIKE '0%' THEN '62' \|\| substr\(d, 2\) WHEN d LIKE '8%' THEN '62' \|\| d ELSE d END/);
});

const PROJEK = [
  { nama_projek: 'Jaket Angkatan', qty: 30, status: 'sedang dikerjakan', tahap: 'Sablon', progress_persen: 55, deadline: '2026-12-03', telat: true, telat_hari: 3,
    spk: { jenis_order: 'Jaket Varsity', model: 'Varsity', bahan: 'Fleece', warna: 'Navy', sablon: 'Bordir' } },
  { nama_projek: 'Kaos Panitia', qty: 48, status: 'sedang dikerjakan', tahap: 'Jahit', progress_persen: 15, deadline: '2026-12-12', sisa_hari: 6, telat: false },
];

test('prompt: projek_savior ikut dikirim + aturan 16-18', () => {
  const $ = stub({
    'Cari Knowledge Qdrant': { result: { points: [] } },
    'Hasil Customer': { customer_name: 'Pelanggan 1', message_text: 'kak pesanan saya sampai mana?', recent_messages: [], orders: [], projek_savior: PROJEK },
    'Normalisasi dan Verifikasi': { text: 'kak pesanan saya sampai mana?' },
  });
  const out = new Function('$', '$input', '$env', node(main, 'Siapkan Keputusan AI').parameters.jsCode)($, { first: () => ({ json: { result: { points: [] } } }) }, { OPENROUTER_MODEL: 'x' })[0].json;
  const payload = JSON.parse(out.requestBody.messages[1].content);
  const system = out.requestBody.messages[0].content;
  assert.deepEqual(payload.projek_savior, PROJEK);
  assert.match(system, /16\. PROGRESS PROJEK \(projek_savior/);
  assert.match(system, /17\. CONTOH PROJEK \(knowledge content_type "contoh_projek"\)/);
  assert.match(system, /18\. ORDER ULANG/);
  assert.match(system, /Jangan pernah menyebut atau menebak projek\/pelanggan lain/);
  // Tanpa field (database belum dimigrasi): array kosong
  const $2 = stub({ 'Cari Knowledge Qdrant': { result: { points: [] } }, 'Hasil Customer': { message_text: 'halo', orders: [] }, 'Normalisasi dan Verifikasi': { text: 'halo' } });
  const out2 = new Function('$', '$input', '$env', node(main, 'Siapkan Keputusan AI').parameters.jsCode)($2, { first: () => ({ json: { result: { points: [] } } }) }, { OPENROUTER_MODEL: 'x' })[0].json;
  assert.deepEqual(JSON.parse(out2.requestBody.messages[1].content).projek_savior, []);
});

const parse = (decision, { message, projek = PROJEK, orders = [] }) => {
  const $ = stub({
    'Hasil Customer': { customer_phone: '6281200000001', message_text: message, orders, recent_messages: [], projek_savior: projek },
    'Siapkan Keputusan AI': { knowledge: [], assetRequest: {}, gambarDariAdmin: null },
  });
  const content = JSON.stringify({ action: 'AUTO_REPLY', confidence: 0.9, reply: '', needs_summary: '', owner_question: '', asset_id: '', followup_tiket_terbuka: false, sapaan: false, opsi: [], konteks_order: '', jenis: 'jawaban', ...decision });
  return new Function('$', '$json', '$env', node(main, 'Parse Keputusan AI').parameters.jsCode)($, { choices: [{ finish_reason: 'stop', message: { content } }] }, {})[0].json;
};

test('pengaman: progress dari projek_savior boleh dijawab otomatis; yang lewat deadline membuka tiket owner', () => {
  const telat = parse({ reply: 'Mohon maaf kak, jaket angkatannya mundur dari jadwal, sekarang masih di tahap sablon sekitar 55%.' }, { message: 'kak pesanan saya sudah sampai mana ya?' });
  assert.equal(telat.action, 'AUTO_REPLY', 'tidak dieskalasi walau data_order kosong');
  assert.equal(telat.buka_tiket, true);
  assert.match(telat.owner_question, /Projek Jaket Angkatan lewat deadline 3 hari \(tahap Sablon, 55%\)/);

  // Model menulis tanggal perkiraan / tidak minta maaf untuk projek telat: diganti balasan baku dari data
  for (const r of ['Jaket Angkatan masih di tahap Sablon, sekitar 55% selesai. Perkiraan selesai 12 Desember 2026.', 'Mohon maaf kak, insyaallah selesai besok ya.']) {
    const salah = parse({ reply: r }, { message: 'kak jaket saya kok belum jadi ya? harusnya kan udah selesai' });
    assert.equal(salah.reply, 'Mohon maaf kak, Jaket Angkatan mundur dari jadwal. Sekarang masih di tahap sablon, sekitar 55%. Perkembangannya segera kami kabari ya.');
    assert.equal(salah.buka_tiket, true);
  }
  // Model memilih ESCALATE untuk projek telat: balasan penahan tetap minta maaf
  const esk = parse({ action: 'ESCALATE', jenis: 'eskalasi', reply: '' }, { message: 'kak jaket saya kok belum jadi ya? harusnya kan udah selesai' });
  assert.equal(esk.action, 'ESCALATE');
  assert.match(esk.reply_penahan, /Mohon maaf kak, Jaket Angkatan mundur dari jadwal/);
  const benar = parse({ reply: 'baik kak.. mohon maaf ya, jaket angkatan masih di tahap sablon sekitar 55%, sudah lewat 3 hari dari jadwal. Perkembangannya segera kami kabari.' }, { message: 'kak jaket saya kok belum jadi ya?' });
  assert.match(benar.reply, /sudah lewat 3 hari/, 'balasan model yang benar tidak diganti');

  const tepat = parse({ reply: 'Kaos panitianya sekarang di tahap jahit kak, sekitar 15%, deadline 12 Desember.' }, { message: 'kak pesanan saya sudah sampai mana ya?', projek: [PROJEK[1]] });
  assert.equal(tepat.action, 'AUTO_REPLY');
  assert.equal(tepat.buka_tiket, false, 'belum telat: tidak perlu tiket');

  const tanpa = parse({ reply: 'Sudah jadi kak.' }, { message: 'kak pesanan saya kapan jadi?', projek: [] });
  assert.equal(tanpa.action, 'ESCALATE', 'tanpa data order/projek tetap eskalasi seperti sebelumnya');

  // Order ulang dengan produk/model/warna di konteks: tidak diganti "bentukan design yang mirip" + gambar contoh lain
  const ulangDecision = { jenis: 'alur_order', reply: 'Siap kak, sama seperti Kaos Komunitas ya: kaos oblong, Cotton Combed 30s putih, sablon DTF. Ada perubahan?',
    konteks_order: 'order ulang: Kaos Komunitas; produk: kaos; model: oblong; warna: putih; bahan: cotton combed 30s' };
  const ulang = new Function('$', '$json', '$env', node(main, 'Parse Keputusan AI').parameters.jsCode)(stub({
    'Hasil Customer': { customer_phone: '6281200000001', message_text: 'kak saya mau order ulang kaos yang kemarin ya, sama persis', orders: [], recent_messages: [], projek_savior: PROJEK },
    'Siapkan Keputusan AI': { knowledge: [{ content_type: 'image_asset', asset_id: 'kaos-tosca', asset_path: '/x.jpg', mime_type: 'image/jpeg', asset_kind: 'contoh_produk', asset_detail: 'contoh_produk', produk: 'kaos', asset_description: 'kaos tosca' }], assetRequest: {}, gambarDariAdmin: null },
  }), { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ action: 'AUTO_REPLY', confidence: 0.9, needs_summary: '', owner_question: '', asset_id: '', followup_tiket_terbuka: false, sapaan: false, opsi: [], ...ulangDecision }) } }] }, {})[0].json;
  assert.match(ulang.reply, /Cotton Combed 30s putih/);
  assert.equal(ulang.selected_asset, null, 'tidak mengirim gambar contoh lain saat order ulang');
  // Tanpa tag "order ulang:" di konteks (model lupa): tetap dikenali dari pesan + projek_savior
  const ulang2 = new Function('$', '$json', '$env', node(main, 'Parse Keputusan AI').parameters.jsCode)(stub({
    'Hasil Customer': { customer_phone: '6281200000001', message_text: 'kak saya mau order ulang kaos yang kemarin ya, sama persis', orders: [], recent_messages: [], projek_savior: PROJEK },
    'Siapkan Keputusan AI': { knowledge: [{ content_type: 'image_asset', asset_id: 'kaos-tosca', asset_path: '/x.jpg', mime_type: 'image/jpeg', asset_kind: 'contoh_produk', asset_detail: 'contoh_produk', produk: 'kaos', asset_description: 'kaos tosca' }], assetRequest: {}, gambarDariAdmin: null },
  }), { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ action: 'AUTO_REPLY', confidence: 0.9, needs_summary: '', owner_question: '', asset_id: '', followup_tiket_terbuka: false, sapaan: false, opsi: [], ...ulangDecision, konteks_order: 'produk: kaos; model: oblong; warna: putih; bahan: cotton combed 30s' }) } }] }, {})[0].json;
  assert.match(ulang2.reply, /Cotton Combed 30s putih/);
  assert.equal(ulang2.selected_asset, null);
  // Dua projek: kalimat progres yang menyebut nama projek tidak dibuang walau opsinya nama projek
  const dua = parse({ reply: 'baik kak.. Jaket Angkatan (Sablon, sekitar 55%); Kaos Panitia (Jahit, sekitar 15%). Mau detail projek mana?', opsi: ['Jaket Angkatan', 'Kaos Panitia'] }, { message: 'progres pesanan saya gimana kak?', projek: PROJEK.map((p) => ({ ...p, telat: false })) });
  assert.match(dua.reply, /Jaket Angkatan \(Sablon, sekitar 55%\); Kaos Panitia \(Jahit, sekitar 15%\)/);
  // Nominal yang dieja dibuang
  const eja = parse({ reply: 'Untuk 50 pcs total 1.485.000 (dua juta empat ratus delapan puluh lima ribu).' }, { message: 'jadi totalnya 1.485.000 ya kak untuk 50 pcs?', projek: [], orders: [{ total: 1485000 }] });
  assert.equal(eja.reply, 'Untuk 50 pcs total 1.485.000.');
  // "Berikut price list" tanpa gambar/angka: eskalasi
  const kosong = parse({ reply: 'baik kak.. berikut price list tote bag kanvas ya' }, { message: 'harga tote bag kanvas kalau 50 pcs berapa ya?', projek: [] });
  assert.equal(kosong.action, 'ESCALATE');

  const lain = parse({ reply: 'Halo kak, ada yang bisa kami bantu?', jenis: 'sapaan', sapaan: true }, { message: 'halo kak' });
  assert.equal(lain.buka_tiket, false, 'sapaan dari pelanggan dengan projek telat tidak membuka tiket');
});

test('"Buat Points SPK": waktu ditambah tetap, diupdate hanya saat isi berubah', () => {
  const [wf] = JSON.parse(read('../workflows/sinkron-spk-knowledge.json'));
  assert.deepEqual(targets(wf, 'Embedding Knowledge SPK'), ['Ambil Waktu SPK Lama']);
  assert.deepEqual(targets(wf, 'Ambil Waktu SPK Lama'), ['Buat Points SPK']);
  assert.match(node(wf, 'Ambil Waktu SPK Lama').parameters.jsonBody, /ids: \$\('Bangun Knowledge SPK'\)/);
  const code = node(wf, 'Buat Points SPK').parameters.jsCode;
  assert.equal(code, read('../workflows/snippets/buat-points-spk.js').trim());
  const docs = [
    { id: 'a', payload: { text: 'sama', source: 'savior_spk' } },
    { id: 'b', payload: { text: 'baru berubah', source: 'savior_spk' } },
    { id: 'c', payload: { text: 'kelompok baru', source: 'savior_spk' } },
  ];
  const lama = { result: [
    { id: 'a', payload: { text: 'sama', created_at: '2026-11-01T18:00:00Z', updated_at: '2026-11-02T18:00:00Z' } },
    { id: 'b', payload: { text: 'lama', created_at: '2026-11-01T18:00:00Z', updated_at: '2026-11-01T18:00:00Z' } },
  ] };
  const $ = stub({ 'Bangun Knowledge SPK': { docs }, 'Embedding Knowledge SPK': { data: docs.map((_, i) => ({ index: i, embedding: [i] })) } });
  const [{ json }] = new Function('$', '$input', code)($, { first: () => ({ json: lama }) });
  const [a, b, c] = json.points.map((p) => p.payload);
  assert.equal(a.created_at, '2026-11-01T18:00:00Z');
  assert.equal(a.updated_at, '2026-11-02T18:00:00Z', 'isi sama: waktu diupdate tidak berubah');
  assert.equal(b.created_at, '2026-11-01T18:00:00Z');
  assert.equal(b.updated_at, b.synced_at, 'isi berubah: diupdate = sinkron sekarang');
  assert.equal(c.created_at, c.synced_at, 'kelompok baru: ditambah = sinkron sekarang');
  assert.deepEqual(json.points.map((p) => p.vector), [[0], [1], [2]]);
  // Qdrant gagal dibaca (neverError): semua dianggap baru, sinkron tetap jalan
  const [{ json: j2 }] = new Function('$', '$input', code)($, { first: () => ({ json: {} }) });
  assert.equal(j2.points.length, 3);
});
