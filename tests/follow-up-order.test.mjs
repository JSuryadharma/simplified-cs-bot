// Tes follow up order yang terhenti (tanpa n8n):
// - workflow utama: cabang "Siapkan Catat Lead" -> "DB Catat Lead Order" (deteksi niat order),
// - workflow follow-up-order: parameter jadwal/dashboard, prompt AI, perapian pesan + payload
//   WhatsApp (text / template / tidak dikirim di luar 24 jam), hasil kirim, dan wiring.
// Tes SQL (bot.order_leads) dijalankan manual di Postgres, lihat docs/FOLLOW-UP.md.
// Jalankan: node tests/follow-up-order.test.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const [main] = JSON.parse(read('../workflows/wa-admin-lengkap.json'));
const [fu] = JSON.parse(read('../workflows/follow-up-order.json'));
const node = (wf, name) => {
  const found = wf.nodes.find((n) => n.name === name);
  assert.ok(found, `node "${name}" ada`);
  return found;
};
const targets = (wf, name, output = 0) => (wf.connections[name]?.main?.[output] || []).map((c) => c.node);
const stub = (nodes) => (name) => ({ first: () => ({ json: nodes[name] }), item: { json: nodes[name] } });
const run = (src, names, values) => new Function(...names, src)(...values);
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

const snippet = {
  lead: read('../workflows/snippets/catat-lead-order.js'),
  param: read('../workflows/snippets/parameter-follow-up.js'),
  prompt: read('../workflows/snippets/siapkan-follow-up.js'),
  rapikan: read('../workflows/snippets/rapikan-follow-up.js'),
  hasil: read('../workflows/snippets/hasil-kirim-follow-up.js'),
};

const cases = [];
const test = (name, fn) => cases.push([name, fn]);

// ---------- workflow utama ----------
const catat = (message, decision = {}, menjawabOpsi = null) => run(snippet.lead, ['$', '$input'], [
  stub({ 'Hasil Customer': { customer_phone: '6281200000001', customer_name: 'Pelanggan 1', message_text: message }, 'Siapkan Keputusan AI': { menjawabOpsi } }),
  { first: () => ({ json: { action: 'AUTO_REPLY', reply: 'Bisa kak', konteks_order: '', ...decision } }) },
])[0].json;

test('isi node "Siapkan Catat Lead" sama dengan snippet', () => {
  assert.equal(node(main, 'Siapkan Catat Lead').parameters.jsCode, snippet.lead);
});

test('cabang lead adalah cabang samping Parse Keputusan AI; alur balasan tetap', () => {
  assert.deepEqual(targets(main, 'Parse Keputusan AI'), ['Perlu Tiket?', 'Siapkan Catat Lead']);
  assert.deepEqual(targets(main, 'Siapkan Catat Lead'), ['DB Catat Lead Order']);
  assert.deepEqual(targets(main, 'DB Catat Lead Order'), []);
  const http = node(main, 'DB Catat Lead Order');
  assert.match(http.parameters.url, /\/rpc\/track_lead/);
  assert.equal(http.parameters.options.response.response.neverError, true);
  assert.equal(http.onError, 'continueRegularOutput');
  assert.equal(node(main, 'Siapkan Catat Lead').onError, 'continueRegularOutput');
});

test('niat order terdeteksi dari teks', () => {
  for (const m of ['saya mau order kaos', 'Halo kak, mau order jaket bisa?', 'bisa bikin hoodie 24 pcs?', 'pengen pesan seragam kantor', 'pesan 30 pcs polo', 'bikin kaos sablon', 'terima order custom?']) {
    assert.equal(catat(m).p_order_intent, true, m);
  }
});

test('bukan niat order: sapaan, status pesanan, tanya umum', () => {
  for (const m of ['halo', 'pesanan saya kapan jadi?', 'order saya sudah dikirim belum', 'resinya mana kak', 'makasih kak', 'alamat tokonya dimana?']) {
    assert.equal(catat(m).p_order_intent, false, m);
  }
});

test('konteks_order dari AI atau opsi alur order juga dihitung niat order', () => {
  assert.equal(catat('V-neck', { konteks_order: 'produk: kaos; model: V-neck' }).p_order_intent, true);
  const r = catat('Butuh referensi', {}, { pertanyaan: 'Sudah ada desain?', pilihan: 'Butuh referensi', konteks: 'produk: kaos' });
  assert.equal(r.p_order_intent, true);
  assert.equal(r.p_konteks, 'produk: kaos');
});

test('balasan bot dicatat hanya untuk AUTO_REPLY', () => {
  assert.equal(catat('mau order kaos').p_bot_reply, 'Bisa kak');
  assert.equal(catat('mau order kaos harganya?', { action: 'ESCALATE', reply: '' }).p_bot_reply, '');
  const r = catat('mau order kaos');
  assert.deepEqual(Object.keys(r).sort(), ['p_bot_reply', 'p_konteks', 'p_name', 'p_order_intent', 'p_phone', 'p_text']);
});

// ---------- workflow follow-up-order ----------
// trigger: {} = jadwal, { headers, body } = webhook dashboard; db = pengaturan dari menu Pengaturan (bot.settings)
const param = (trigger, env = {}, db = {}) => run(snippet.param, ['$', '$input', '$env'], [
  (name) => {
    if (name !== 'Webhook Follow Up Sekarang' || !(trigger.headers || trigger.body)) throw new Error(`node ${name} belum dijalankan`);
    return { first: () => ({ json: trigger }) };
  },
  { first: () => ({ json: { key: 'followup', value: db } }) },
  env,
])[0].json;
const jamJakarta = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: 'Asia/Jakarta' }).format(new Date())) % 24;
const semuaJam = { FOLLOWUP_HOURS: '0-24' };

test('isi node workflow follow up sama dengan snippet', () => {
  assert.equal(node(fu, 'Siapkan Parameter').parameters.jsCode, snippet.param);
  assert.equal(node(fu, 'Siapkan Prompt Follow Up').parameters.jsCode, snippet.prompt);
  assert.equal(node(fu, 'Rapikan Pesan Follow Up').parameters.jsCode, snippet.rapikan);
  assert.equal(node(fu, 'Rapikan Pesan Follow Up').parameters.mode, 'runOnceForEachItem');
  assert.equal(node(fu, 'Hasil Kirim Follow Up').parameters.jsCode, snippet.hasil);
  assert.equal(node(fu, 'Hasil Kirim Follow Up').parameters.mode, 'runOnceForEachItem');
});

test('wiring workflow follow up', () => {
  assert.equal(fu.id, 'follow-up-order');
  assert.deepEqual(targets(fu, 'Jadwal Follow Up'), ['DB Pengaturan Follow Up']);
  assert.deepEqual(targets(fu, 'Webhook Follow Up Sekarang'), ['DB Pengaturan Follow Up']);
  assert.deepEqual(targets(fu, 'DB Pengaturan Follow Up'), ['Siapkan Parameter']);
  assert.match(node(fu, 'DB Pengaturan Follow Up').parameters.url, /\/rpc\/get_settings/);
  assert.equal(node(fu, 'DB Pengaturan Follow Up').onError, 'continueRegularOutput');
  assert.deepEqual(targets(fu, 'Boleh Jalan?', 0), ['DB Lead Jatuh Tempo']);
  assert.deepEqual(targets(fu, 'Boleh Jalan?', 1), ['Lewati']);
  assert.deepEqual(targets(fu, 'DB Lead Jatuh Tempo'), ['Siapkan Prompt Follow Up']);
  assert.deepEqual(targets(fu, 'Siapkan Prompt Follow Up'), ['LLM Tulis Follow Up']);
  assert.deepEqual(targets(fu, 'LLM Tulis Follow Up'), ['Rapikan Pesan Follow Up']);
  assert.deepEqual(targets(fu, 'Rapikan Pesan Follow Up'), ['Siap Kirim?']);
  assert.deepEqual(targets(fu, 'Siap Kirim?', 0), ['Kirim Follow Up WA']);
  assert.deepEqual(targets(fu, 'Siap Kirim?', 1), ['DB Catat Follow Up']);
  assert.deepEqual(targets(fu, 'Hasil Kirim Follow Up'), ['DB Catat Follow Up']);
  assert.match(node(fu, 'DB Lead Jatuh Tempo').parameters.url, /\/rpc\/followup_due/);
  assert.match(node(fu, 'DB Catat Follow Up').parameters.url, /\/rpc\/mark_followup/);
  const wh = node(fu, 'Webhook Follow Up Sekarang').parameters;
  assert.equal(wh.path, 'followup/run');
  assert.equal(wh.responseMode, 'onReceived');
});

test('kirim WhatsApp lewat nomor bisnis dengan credential WhatsApp', () => {
  const n = node(fu, 'Kirim Follow Up WA');
  assert.match(n.parameters.url, /WA_BUSINESS_PHONE_NUMBER_ID \|\| '1206698449192012'/);
  assert.equal(n.parameters.nodeCredentialType, 'whatsAppApi');
  assert.equal(n.credentials.whatsAppApi.name, 'WhatsApp account');
  assert.equal(n.parameters.options.response.response.neverError, true);
});

test('parameter jadwal: default 3 hari, maks 1, bisa diubah lewat env', () => {
  const d = param({}, semuaJam);
  assert.equal(d.run, true);
  assert.equal(d.source, 'jadwal');
  assert.equal(d.p_days, 3);
  assert.equal(d.p_max, 1);
  assert.equal(d.p_lead_id, null);
  const c = param({}, { ...semuaJam, FOLLOWUP_AFTER_DAYS: '0,5', FOLLOWUP_MAX: '2', FOLLOWUP_BATCH: '5' });
  assert.equal(c.p_days, 0.5);
  assert.equal(c.p_max, 2);
  assert.equal(c.p_limit, 5);
  assert.equal(param({}, { ...semuaJam, FOLLOWUP_ENABLED: 'false' }).run, false);
});

test('parameter: pengaturan dashboard menang atas env, kosong = env', () => {
  const env = { FOLLOWUP_HOURS: '0-24', FOLLOWUP_AFTER_DAYS: '3', FOLLOWUP_MAX: '1', WA_FOLLOWUP_TEMPLATE: 'dari_env' };
  const r = param({}, env, { after_days: 5, max: 2, template: 'follow_up_order', template_lang: 'en', batch: 7 });
  assert.equal(r.p_days, 5);
  assert.equal(r.p_max, 2);
  assert.equal(r.p_limit, 7);
  assert.equal(r.template, 'follow_up_order');
  assert.equal(r.template_lang, 'en');
  const kosong = param({}, env, { after_days: '', template: '' });
  assert.equal(kosong.p_days, 3);
  assert.equal(kosong.template, 'dari_env');
  assert.equal(kosong.template_lang, 'id');
  assert.equal(param({}, env, { enabled: false }).run, false);
  const gagalDb = run(snippet.param, ['$', '$input', '$env'], [() => { throw new Error('x'); }, { first: () => ({ json: { message: 'error' } }) }, env])[0].json;
  assert.equal(gagalDb.p_days, 3, 'DB gagal dibaca -> env');
});

test('parameter: jam kirim dari pengaturan dashboard', () => {
  const luar = { hours_start: (jamJakarta + 1) % 24, hours_end: (jamJakarta + 2) % 24 };
  assert.equal(param({}, { FOLLOWUP_HOURS: '0-24' }, luar).run, false);
  assert.equal(param({}, { FOLLOWUP_HOURS: `${(jamJakarta + 1) % 24}-${(jamJakarta + 2) % 24}` }, { hours_start: 0, hours_end: 24 }).run, true);
});

test('prompt: template dan bahasa dari Siapkan Parameter', () => {
  const items = [LEAD].map((json) => ({ json }));
  const out = run(snippet.prompt, ['$', '$input', '$env'], [
    (name) => ({ first: () => ({ json: name === 'Siapkan Parameter' ? { template: 'follow_up_order', template_lang: 'id' } : {} }) }),
    { all: () => items }, {},
  ]).map((i) => i.json)[0];
  assert.equal(out.mode, 'template');
  assert.equal(out.template, 'follow_up_order');
  assert.equal(out.template_lang, 'id');
});

test('parameter jadwal: di luar jam kirim tidak jalan', () => {
  const luar = `${(jamJakarta + 1) % 24}-${(jamJakarta + 2) % 24}`;
  const r = param({}, { FOLLOWUP_HOURS: luar });
  assert.equal(r.run, false);
  assert.match(r.reason, /di luar jam kirim/);
  assert.equal(param({}, { FOLLOWUP_HOURS: `${jamJakarta}-${(jamJakarta + 1) % 24 || 24}` }).run, true);
});

test('parameter dashboard: butuh secret + lead_id, jalan walau cron dimatikan', () => {
  const id = '07bcee1e-a2a0-45c0-946b-e30391dfe099';
  const env = { DASHBOARD_SEND_SECRET: 's3cret', FOLLOWUP_ENABLED: 'false', FOLLOWUP_HOURS: `${(jamJakarta + 1) % 24}-${(jamJakarta + 2) % 24}` };
  const ok = param({ headers: { 'x-dashboard-secret': 's3cret' }, body: { lead_id: id } }, env);
  assert.equal(ok.run, true);
  assert.equal(ok.source, 'dashboard');
  assert.equal(ok.p_lead_id, id);
  assert.equal(param({ headers: { 'x-dashboard-secret': 'salah' }, body: { lead_id: id } }, env).run, false);
  assert.equal(param({ headers: {}, body: { lead_id: id } }, { FOLLOWUP_HOURS: '0-24' }).run, false, 'secret kosong ditolak');
  assert.equal(param({ headers: { 'x-dashboard-secret': 's3cret' }, body: { lead_id: 'x; drop' } }, env).run, false);
});

const LEAD = {
  lead_id: '07bcee1e-a2a0-45c0-946b-e30391dfe099', customer_phone: '6281200000001', customer_name: 'Pelanggan 1',
  intent_text: 'saya mau order kaos', konteks_order: 'butuh referensi; produk: kaos', last_customer_text: 'Butuh referensi',
  last_bot_text: 'Kalau boleh tau kakak mau order jenis apa?', followup_count: 0, within_24h: false,
  last_activity_at: new Date(Date.now() - 4 * 86400000).toISOString(),
};
const prompt = (items, env = {}) => run(snippet.prompt, ['$', '$input', '$env'], [() => { throw new Error('belum dijalankan'); }, { all: () => items.map((json) => ({ json })) }, env]).map((i) => i.json);

test('prompt: satu item per lead, dari array PostgREST atau item terpisah', () => {
  assert.equal(prompt([[LEAD, { ...LEAD, lead_id: 'b' }]]).length, 2);
  assert.equal(prompt([LEAD, { ...LEAD, lead_id: 'b' }]).length, 2);
  assert.equal(prompt([[]]).length, 0);
  assert.equal(prompt([{}]).length, 0);
});

test('prompt: mode kirim mengikuti aturan 24 jam', () => {
  assert.equal(prompt([{ ...LEAD, within_24h: true }])[0].mode, 'text');
  assert.equal(prompt([LEAD])[0].mode, 'none');
  const t = prompt([LEAD], { WA_FOLLOWUP_TEMPLATE: 'follow_up_order' })[0];
  assert.equal(t.mode, 'template');
  assert.equal(t.template, 'follow_up_order');
});

test('prompt: isi konteks lead, aturan gaya, dan schema JSON', () => {
  const p = prompt([LEAD], { WA_FOLLOWUP_TEMPLATE: 'x' })[0];
  const system = p.requestBody.messages[0].content;
  const payload = JSON.parse(p.requestBody.messages[1].content);
  assert.equal(payload.niat_order, 'saya mau order kaos');
  assert.equal(payload.konteks_order, 'butuh referensi; produk: kaos');
  assert.equal(payload.follow_up_ke, 1);
  assert.equal(payload.tanpa_sapaan, true);
  assert.equal(payload.hari_sejak_chat_terakhir, 4);
  assert.equal(payload.nama_pelanggan, '', 'nama generik "Pelanggan 1" tidak dipakai');
  assert.match(system, /"kak"/);
  assert.match(system, /🤗/);
  assert.match(system, /Jangan menyebut harga/);
  assert.deepEqual(p.requestBody.response_format.json_schema.schema.required, ['pesan']);
  assert.ok(p.requestBody.temperature >= 0.7, 'variasi kalimat');
  const kedua = JSON.parse(prompt([{ ...LEAD, followup_count: 1, last_followup_text: 'Kak, masih jadi order kaosnya?' }])[0].requestBody.messages[1].content);
  assert.equal(kedua.follow_up_ke, 2);
  assert.equal(kedua.follow_up_sebelumnya, 'Kak, masih jadi order kaosnya?');
});

const rapikan = (pesan, prep = {}, res = null, env = {}) => run(snippet.rapikan, ['$', '$json', '$env'], [
  stub({ 'Siapkan Prompt Follow Up': { lead_id: LEAD.lead_id, customer_phone: '6281200000001', mode: 'text', template: '', ...prep } }),
  res || { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ pesan }) } }] },
  env,
]).json;

test('rapikan: emoji dibuang, maksimal satu 🙏🏻 di akhir, satu paragraf', () => {
  const r = rapikan('Siang kak 🤗😊\nkemarin sempat tanya kaos ya.\n\nMasih jadi order? 🙏🏻🙏🏻');
  assert.equal(r.p_text, 'Siang kak kemarin sempat tanya kaos ya. Masih jadi order? 🙏🏻');
  assert.ok(!/🤗|😊/u.test(r.p_text));
  assert.equal((r.p_text.match(/🙏/gu) || []).length, 1);
  assert.ok(!r.p_text.includes('\n'));
  assert.equal(r.send, true);
  assert.equal(r.p_error, '');
});

test('rapikan: payload text untuk dalam 24 jam', () => {
  const r = rapikan('Kak, masih jadi order kaosnya?');
  assert.deepEqual(r.whatsapp_payload, { messaging_product: 'whatsapp', recipient_type: 'individual', to: '6281200000001', type: 'text', text: { preview_url: false, body: 'Kak, masih jadi order kaosnya?' } });
});

test('rapikan: payload template, sapaan di awal dibuang (template sudah "Halo kak,")', () => {
  const r = rapikan('Halo kak, kemarin sempat tanya kaos. Masih jadi?', { mode: 'template', template: 'follow_up_order' }, null, { WA_FOLLOWUP_TEMPLATE_LANG: 'id' });
  assert.equal(r.p_text, 'Kemarin sempat tanya kaos. Masih jadi?');
  assert.equal(r.whatsapp_payload.type, 'template');
  assert.equal(r.whatsapp_payload.template.name, 'follow_up_order');
  assert.equal(r.whatsapp_payload.template.language.code, 'id');
  assert.deepEqual(r.whatsapp_payload.template.components, [{ type: 'body', parameters: [{ type: 'text', text: 'Kemarin sempat tanya kaos. Masih jadi?' }] }]);
  assert.equal(r.send, true);
});

test('rapikan: lewat 24 jam tanpa template -> tidak dikirim, draf + alasan disimpan', () => {
  const r = rapikan('Kak, masih jadi order kaosnya?', { mode: 'none' });
  assert.equal(r.send, false);
  assert.equal(r.p_sent, false);
  assert.equal(r.p_text, 'Kak, masih jadi order kaosnya?');
  assert.match(r.p_error, /24 jam/);
  assert.match(r.p_error, /menu Pengaturan/);
});

test('rapikan: AI gagal / terpotong -> tidak dikirim', () => {
  const gagal = rapikan('', {}, { error: { message: 'rate limit' } });
  assert.equal(gagal.send, false);
  assert.match(gagal.p_error, /AI gagal.*rate limit/);
  const potong = rapikan('', {}, { choices: [{ finish_reason: 'length', message: { content: '{"pesan":"Kak' } }] });
  assert.equal(potong.send, false);
  assert.equal(rapikan('[nama] {{1}}').send, false, 'placeholder saja dianggap kosong');
});

test('rapikan: pesan panjang dipotong di akhir kalimat', () => {
  const panjang = Array.from({ length: 30 }, (_, i) => `Kalimat ke ${i} tentang kaos.`).join(' ');
  const r = rapikan(panjang);
  assert.ok(r.p_text.length <= 600);
  assert.ok(r.p_text.endsWith('.'));
});

const hasil = (res) => run(snippet.hasil, ['$', '$json'], [stub({ 'Rapikan Pesan Follow Up': { p_lead_id: LEAD.lead_id, p_text: 'Kak, masih jadi?', p_sent: false, p_error: '' } }), res]).json;

test('hasil kirim: sukses bila ada message id', () => {
  const r = hasil({ messages: [{ id: 'wamid.X' }] });
  assert.equal(r.p_sent, true);
  assert.equal(r.p_error, '');
  assert.equal(r.provider_message_id, 'wamid.X');
});

test('hasil kirim: error Meta dijelaskan (24 jam / template)', () => {
  const a = hasil({ error: { code: 131047, message: 'Re-engagement message' } });
  assert.equal(a.p_sent, false);
  assert.match(a.p_error, /131047/);
  assert.match(a.p_error, /24 jam/);
  const b = hasil({ error: { code: 132001, message: 'Template name does not exist in the translation' } });
  assert.match(b.p_error, /template/i);
});

test('tidak ada emoji di template pesan sistem selain aturan', () => {
  for (const s of [snippet.param, snippet.hasil]) assert.ok(!EMOJI.test(s));
});

let failed = 0;
for (const [name, fn] of cases) {
  try { fn(); console.log('ok  ', name); } catch (err) { failed++; console.log('FAIL', name, '\n     ', err.message); }
}
console.log(`\n${cases.length - failed}/${cases.length} lulus`);
process.exit(failed ? 1 : 0);
