// Tes follow up percakapan yang menggantung (tanpa n8n):
// - workflow utama: cabang "Siapkan Catat Lead" -> "DB Catat Lead Order" (niat order + pertanyaan bot),
// - backend dashboard (dashboard/followup.mjs): pengaturan, prompt AI, perapian pesan, payload
//   WhatsApp (text / template / tidak dikirim di luar 24 jam), hasil kirim, draf lalu kirim lewat tombol,
// - workflow n8n follow-up-order: hanya endpoint kirim WhatsApp (followup/send).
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
const snippet = { lead: read('../workflows/snippets/catat-lead-order.js') };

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
  assert.deepEqual(targets(main, 'DB Catat Lead Order'), ['Siapkan Catat Order']); // lalu catat order (tests/order-chat.test.mjs)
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
  assert.deepEqual(Object.keys(r).sort(), ['p_bot_reply', 'p_konteks', 'p_name', 'p_order_intent', 'p_pending', 'p_phone', 'p_text']);
});

test('menunggu jawaban: bot bertanya atau memberi opsi (bukan sapaan/basa-basi)', () => {
  assert.equal(catat('ada ukuran XXL?', { reply: 'Ada kak.\nMau warna apa kak?' }).p_pending, true);
  assert.equal(catat('ada ukuran XXL?', { reply: 'Ada kak, mau berapa pcs? 🙏🏻' }).p_pending, true);
  assert.equal(catat('desain', { reply: 'Sudah ada desain kak', options: ['Sudah ada desain', 'Butuh referensi'] }).p_pending, true);
  assert.equal(catat('halo', { reply: 'Halo kak, ada yang bisa dibantu?', is_greeting: true }).p_pending, false);
  assert.equal(catat('makasih', { reply: 'Sama-sama kak. Ada lagi yang bisa dibantu?' }).p_pending, false);
  assert.equal(catat('alamat?', { reply: 'Alamat kami di Bandung kak.' }).p_pending, false);
  assert.equal(catat('harga?', { action: 'ESCALATE', reply: 'Mau warna apa?' }).p_pending, false);
});

// ---------- backend dashboard: dashboard/followup.mjs ----------
const F = await import('../dashboard/followup.mjs');
const SETTINGS = { after_days: 3, template: '', template_lang: 'id' };
const LEAD = {
  lead_id: '07bcee1e-a2a0-45c0-946b-e30391dfe099', customer_phone: '6281200000001', customer_name: 'Pelanggan 1', reason: 'order',
  intent_text: 'saya mau order kaos', konteks_order: 'butuh referensi; produk: kaos', last_customer_text: 'Butuh referensi',
  last_bot_text: 'Kalau boleh tau kakak mau order jenis apa?', followup_count: 0, within_24h: false,
  last_activity_at: new Date(Date.now() - 4 * 86400000).toISOString(),
};
const llmOk = (pesan) => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ pesan }) } }] });

test('mode kirim mengikuti aturan 24 jam WhatsApp', () => {
  assert.equal(F.sendMode({ within_24h: true }, SETTINGS), 'text');
  assert.equal(F.sendMode({ within_24h: false }, SETTINGS), 'none');
  assert.equal(F.sendMode({ within_24h: false }, { ...SETTINGS, template: 'follow_up_order' }), 'template');
});

test('prompt: isi konteks lead, aturan gaya, dan schema JSON', () => {
  const body = F.buildPrompt(LEAD, 'template');
  const system = body.messages[0].content;
  const payload = JSON.parse(body.messages[1].content);
  assert.equal(payload.niat_order, 'saya mau order kaos');
  assert.equal(payload.konteks_order, 'butuh referensi; produk: kaos');
  assert.equal(payload.follow_up_ke, 1);
  assert.equal(payload.tanpa_sapaan, true);
  assert.equal(payload.hari_sejak_chat_terakhir, 4);
  assert.equal(payload.nama_pelanggan, '', 'nama generik "Pelanggan 1" tidak dipakai');
  assert.equal(payload.yang_menggantung, 'order belum dilanjutkan');
  assert.equal(JSON.parse(F.buildPrompt({ ...LEAD, reason: 'pertanyaan' }, 'text').messages[1].content).yang_menggantung, 'pertanyaan admin belum dijawab pelanggan');
  assert.match(system, /pertanyaan admin yang belum dijawab/);
  assert.match(system, /"kak"/);
  assert.match(system, /🤗/);
  assert.match(system, /Jangan menyebut harga/);
  assert.deepEqual(body.response_format.json_schema.schema.required, ['pesan']);
  assert.ok(body.temperature >= 0.7, 'variasi kalimat');
  const kedua = JSON.parse(F.buildPrompt({ ...LEAD, followup_count: 1, last_followup_text: 'Kak, masih jadi?' }, 'text').messages[1].content);
  assert.equal(kedua.follow_up_ke, 2);
  assert.equal(kedua.follow_up_sebelumnya, 'Kak, masih jadi?');
  assert.equal(kedua.tanpa_sapaan, false);
});

test('rapikan: emoji dibuang, maksimal satu 🙏🏻 di akhir, satu paragraf', () => {
  const p = F.cleanMessage(llmOk('Siang kak 🤗😊\nkemarin sempat tanya kaos ya.\n\nMasih jadi order? 🙏🏻🙏🏻'), 'text');
  assert.equal(p, 'Siang kak kemarin sempat tanya kaos ya. Masih jadi order? 🙏🏻');
  assert.equal((p.match(/🙏/gu) || []).length, 1);
});

test('rapikan: mode template membuang sapaan (template sudah "Halo kak,")', () => {
  assert.equal(F.cleanMessage(llmOk('Halo kak, kemarin sempat tanya kaos. Masih jadi?'), 'template'), 'Kemarin sempat tanya kaos. Masih jadi?');
});

test('rapikan: jawaban AI gagal/terpotong/placeholder -> kosong', () => {
  assert.equal(F.cleanMessage({ error: { message: 'rate limit' } }, 'text'), '');
  assert.equal(F.cleanMessage({ choices: [{ finish_reason: 'length', message: { content: '{"pesan":"Kak' } }] }, 'text'), '');
  assert.equal(F.cleanMessage(llmOk('[nama] {{1}}'), 'text'), '');
  const panjang = F.cleanMessage(llmOk(Array.from({ length: 30 }, (_, i) => `Kalimat ke ${i} tentang kaos.`).join(' ')), 'text');
  assert.ok(panjang.length <= 600 && panjang.endsWith('.'));
});

test('payload WhatsApp text dan template', () => {
  assert.deepEqual(F.buildPayload('+62 812-0000-0001', 'Kak, masih jadi?', 'text', SETTINGS),
    { messaging_product: 'whatsapp', recipient_type: 'individual', to: '6281200000001', type: 'text', text: { preview_url: false, body: 'Kak, masih jadi?' } });
  const t = F.buildPayload('6281200000001', 'Masih jadi?', 'template', { ...SETTINGS, template: 'follow_up_order' });
  assert.equal(t.template.name, 'follow_up_order');
  assert.equal(t.template.language.code, 'id');
  assert.deepEqual(t.template.components, [{ type: 'body', parameters: [{ type: 'text', text: 'Masih jadi?' }] }]);
});

test('hasil kirim: sukses / error Meta dijelaskan', () => {
  assert.deepEqual(F.readSendResult({ messages: [{ id: 'wamid.X' }] }), { sent: true, error: '', messageId: 'wamid.X' });
  const a = F.readSendResult({ error: { code: 131047, message: 'Re-engagement message' } });
  assert.equal(a.sent, false);
  assert.match(a.error, /131047.*24 jam/);
  assert.match(F.readSendResult({ error: { code: 132001, message: 'x' } }).error, /template/i);
});

const fakeDeps = (over = {}) => {
  const calls = { rpc: [], llm: 0, wa: [] };
  const deps = {
    getSettings: async () => SETTINGS,
    callRpc: async (fn, body) => { calls.rpc.push([fn, body]); return fn === 'followup_due' ? [LEAD] : {}; },
    llm: async () => { calls.llm++; return llmOk('Kak, kemarin sempat tanya kaos. Masih jadi order?'); },
    sendWa: async (payload) => { calls.wa.push(payload); return { messages: [{ id: 'wamid.1' }] }; },
    ...over,
  };
  return { deps, calls };
};

test('tombol Follow up: AI menulis draf, tidak ada yang dikirim', async () => {
  const { deps, calls } = fakeDeps({ getSettings: async () => ({ ...SETTINGS, template: 'follow_up_order' }) });
  const d = await F.draftFollowup(deps, LEAD.lead_id);
  assert.equal(d.ok, true);
  assert.equal(d.mode, 'template');
  assert.equal(d.text, 'Kak, kemarin sempat tanya kaos. Masih jadi order?');
  assert.equal(calls.wa.length, 0, 'draf tidak dikirim');
  assert.ok(!calls.rpc.some(([fn]) => fn === 'mark_followup'), 'draf tidak dicatat');
  assert.deepEqual(calls.rpc[0], ['followup_due', { p_days: 0, p_max: 0, p_lead_id: LEAD.lead_id, p_limit: 1 }]);
});

test('tombol Follow up: lewat 24 jam tanpa template -> draf + peringatan', async () => {
  const { deps } = fakeDeps();
  const d = await F.draftFollowup(deps, LEAD.lead_id);
  assert.equal(d.mode, 'none');
  assert.match(d.warning, /24 jam/);
  const e = await F.draftFollowup(fakeDeps({ llm: async () => { throw new Error('timeout'); } }).deps, LEAD.lead_id);
  assert.match(e.error, /AI tidak dapat dihubungi/);
});

test('tombol Kirim: teks (hasil edit owner) dikirim dan dicatat', async () => {
  const { deps, calls } = fakeDeps({ getSettings: async () => ({ ...SETTINGS, template: 'follow_up_order' }) });
  const r = await F.sendFollowup(deps, LEAD.lead_id, '  Halo kak, kaosnya   masih jadi? 😊 ');
  assert.equal(r.sent, true);
  assert.equal(calls.llm, 0, 'kirim tidak memanggil AI lagi');
  assert.equal(calls.wa[0].type, 'template');
  assert.equal(calls.wa[0].template.components[0].parameters[0].text, 'Kaosnya masih jadi?');
  const mark = calls.rpc.find(([fn]) => fn === 'mark_followup')[1];
  assert.equal(mark.p_sent, true);
  assert.equal(mark.p_error, null);
});

test('tombol Kirim: kosong / tanpa template / lead tidak aktif / n8n gagal', async () => {
  const a = fakeDeps({ getSettings: async () => ({ ...SETTINGS, template: 't' }) });
  assert.equal((await F.sendFollowup(a.deps, LEAD.lead_id, '  ')).status, 400);
  const b = fakeDeps();
  const r = await F.sendFollowup(b.deps, LEAD.lead_id, 'Kak, masih jadi?');
  assert.equal(r.ok, false);
  assert.match(r.error, /24 jam/);
  assert.equal(b.calls.wa.length, 0);
  const c = fakeDeps({ callRpc: async () => [] });
  assert.equal((await F.sendFollowup(c.deps, LEAD.lead_id, 'Kak?')).status, 409);
  const d = fakeDeps({ getSettings: async () => ({ ...SETTINGS, template: 't' }), sendWa: async () => { throw new Error('ECONNREFUSED'); } });
  const out = await F.sendFollowup(d.deps, LEAD.lead_id, 'Kak, masih jadi?');
  assert.equal(out.sent, false);
  assert.match(d.calls.rpc.find(([fn]) => fn === 'mark_followup')[1].p_error, /n8n.*ECONNREFUSED/);
});

test('tidak ada kiriman otomatis di backend', () => {
  const server = read('../dashboard/server.mjs');
  assert.ok(!/setInterval\(/.test(server), 'tidak ada timer di server');
  assert.ok(!('runFollowups' in F), 'tidak ada putaran otomatis');
  assert.match(server, /\/draft\$/);
});

// ---------- n8n: workflows/follow-up-order.json (hanya kirim) ----------
const validasi = read('../workflows/snippets/validasi-kirim-follow-up.js');
const cekKirim = (headers, body, env = { DASHBOARD_SEND_SECRET: 's3cret' }) => run(validasi, ['$input', '$env'], [{ first: () => ({ json: { headers, body } }) }, env])[0].json;

test('workflow n8n hanya endpoint kirim (tanpa jadwal/AI)', () => {
  assert.equal(fu.id, 'follow-up-order');
  assert.ok(!fu.nodes.some((n) => /scheduleTrigger/.test(n.type)), 'tidak ada cron di n8n');
  assert.ok(!fu.nodes.some((n) => n.type !== 'n8n-nodes-base.stickyNote' && /openrouter/i.test(JSON.stringify(n.parameters))), 'tidak ada panggilan AI di n8n');
  assert.equal(node(fu, 'Validasi Kirim Follow Up').parameters.jsCode, validasi);
  const wh = node(fu, 'Webhook Kirim Follow Up').parameters;
  assert.equal(wh.path, 'followup/send');
  assert.equal(wh.responseMode, 'responseNode');
  assert.deepEqual(targets(fu, 'Webhook Kirim Follow Up'), ['Validasi Kirim Follow Up']);
  assert.deepEqual(targets(fu, 'Boleh Kirim?', 0), ['Kirim Follow Up WA']);
  assert.deepEqual(targets(fu, 'Boleh Kirim?', 1), ['Tolak Kirim Follow Up']);
  assert.deepEqual(targets(fu, 'Kirim Follow Up WA'), ['Jawab Hasil Kirim']);
  const n = node(fu, 'Kirim Follow Up WA');
  assert.match(n.parameters.url, /WA_BUSINESS_PHONE_NUMBER_ID \|\| '1206698449192012'/);
  assert.equal(n.credentials.whatsAppApi.name, 'WhatsApp account');
  assert.equal(n.parameters.options.response.response.neverError, true);
});

test('validasi kirim: secret wajib, hanya text/template ke nomor valid', () => {
  const text = F.buildPayload('6281200000001', 'Kak, masih jadi?', 'text', SETTINGS);
  const ok = cekKirim({ 'x-dashboard-secret': 's3cret' }, { payload: text });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.payload, text);
  const tpl = F.buildPayload('6281200000001', 'Masih jadi?', 'template', { ...SETTINGS, template: 'follow_up_order' });
  assert.deepEqual(cekKirim({ 'x-dashboard-secret': 's3cret' }, { payload: tpl }).payload, tpl);
  const salah = cekKirim({ 'x-dashboard-secret': 'x' }, { payload: text });
  assert.equal(salah.ok, false);
  assert.equal(salah.status, 401);
  assert.equal(cekKirim({}, { payload: text }, {}).ok, false, 'secret kosong ditolak');
  assert.equal(cekKirim({ 'x-dashboard-secret': 's3cret' }, { payload: { ...text, to: '0812 abc' } }).ok, false);
  assert.equal(cekKirim({ 'x-dashboard-secret': 's3cret' }, { payload: { ...text, type: 'image' } }).ok, false);
});

test('pengaturan: hari wajib bilangan bulat, kosong ditolak', () => {
  const ok = { after_days: '3', template: 'follow_up_order', template_lang: 'id' };
  assert.deepEqual(F.validateSettings(ok).value, { after_days: 3, template: 'follow_up_order', template_lang: 'id' });
  for (const bad of ['2.01', 2.01, '2,5', '3e1', '-1', '0', '61', 'tiga', '']) {
    assert.ok(F.validateSettings({ ...ok, after_days: bad }).error, `after_days ${bad} ditolak`);
  }
  assert.ok(F.validateSettings({ ...ok, template: 'Follow Up!' }).error);
  assert.equal(F.validateSettings({ ...ok, template_lang: '' }).value.template_lang, 'id');
});

test('pengaturan: default .env dan nilai tersimpan lama', () => {
  const df = F.envDefaults({ FOLLOWUP_AFTER_DAYS: '2.5' });
  assert.equal(df.after_days, 3, '.env desimal diganti bawaan');
  assert.equal(F.envDefaults({ FOLLOWUP_AFTER_DAYS: '5' }).after_days, 5);
  assert.equal(df.template_lang, 'id');
  const eff = F.effectiveSettings(df, { after_days: 2.01, max: 4, enabled: false, hours_start: 9 });
  assert.equal(eff.after_days, 3, 'nilai lama 2.01 diabaikan');
  assert.deepEqual(Object.keys(eff).sort(), ['after_days', 'template', 'template_lang'], 'kunci lama tidak dipakai');
  assert.equal(F.effectiveSettings(df, { after_days: 7 }).after_days, 7);
});

test('dashboard: tombol Follow up -> draf -> Kirim, pengaturan sederhana', () => {
  const html = read('../dashboard/public/index.html');
  assert.match(html, /<input[^>]*id="fuDays"[^>]*step="1"[^>]*required data-int/);
  for (const id of ['fuEnabled', 'fuMax', 'fuStart', 'fuEnd']) assert.ok(!html.includes('id="' + id + '"'), id + ' dihapus');
  assert.match(html, /fillSettings\(d\.settings \|\| df\)/, 'form diisi nilai yang berlaku');
  assert.match(html, /data-act="draft">Follow up</);
  assert.match(html, /data-act="send">Kirim</);
  assert.match(html, /api\/leads\/' \+ id \+ '\/draft/);
  assert.ok(!/confirm\('Kirim follow up/.test(html));
});

let failed = 0;
for (const [name, fn] of cases) {
  try { await fn(); console.log('ok  ', name); } catch (err) { failed++; console.log('FAIL', name, '\n     ', err.message); }
}
console.log(`\n${cases.length - failed}/${cases.length} lulus`);
process.exit(failed ? 1 : 0);
