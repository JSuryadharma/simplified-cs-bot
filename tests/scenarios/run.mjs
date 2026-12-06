// Jalankan skenario percakapan (tests/scenarios/scenarios.json) ke n8n sandbox lalu periksa setiap
// balasan bot (mock-whatsapp), tiket dashboard, dan lead follow up. Lihat SKENARIO.md.
//
//   bash tests/sandbox/setup.sh
//   node tests/scenarios/run.mjs [A1,E1 | E] [--repeat N] [--parallel 4] [--keep]
//
// --keep: jangan hapus data uji (tiket/lead/order nomor 62899…) setelah selesai.
// Hasil: tests/results/scenarios-<waktu>.json dan .md
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '../../scripts/lib.mjs';
import { draftFollowup } from '../../dashboard/followup.mjs';

loadEnv();
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const SANDBOX_URL = process.env.SANDBOX_N8N_URL || 'http://localhost:5679';
const MOCK_URL = process.env.MOCK_WHATSAPP_URL_HOST || 'http://localhost:8080';
const DB_API = process.env.SANDBOX_DB_API_URL || 'http://localhost:3012'; // database bot uji (db-api-test)
const QDRANT = process.env.QDRANT_HOST_URL || 'http://localhost:6333';
const COLLECTION = process.env.SANDBOX_QDRANT_COLLECTION || process.env.QDRANT_COLLECTION || 'wa_knowledge_openrouter';
const OWNER = String(process.env.OWNER_PHONE || '').replace(/\D/g, '');
const STEP_TIMEOUT_MS = Number(process.env.STEP_TIMEOUT_MS || 240000);
const TEST_PREFIX = '62899';

if (/:5678\b|ngrok|jsur\.site/.test(SANDBOX_URL) || /:3002\b/.test(DB_API)) throw new Error('Tes hanya boleh ke n8n sandbox (5679), bukan instance live');

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const repeat = Number(args[args.indexOf('--repeat') + 1]) > 0 && args.includes('--repeat') ? Number(args[args.indexOf('--repeat') + 1]) : 1;
const filter = args.filter((a, i) => !a.startsWith('--') && !['--repeat', '--parallel'].includes(args[i - 1])).join(',').split(',').filter(Boolean);
const { scenarios } = JSON.parse(fs.readFileSync(path.join(here, 'scenarios.json'), 'utf8'));
const selected = filter.length ? scenarios.filter((s) => filter.includes(s.id) || filter.includes(s.group)) : scenarios;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const runTag = new Date().toISOString().replace(/[-:T]/g, '').slice(6, 12); // DDhhmm

// ---------- n8n sandbox (Postgres db-test, database n8n) ----------
const DB_TEST = process.env.SANDBOX_DB_CONTAINER || 'simplified-cs-bot-db-test-1';
function pg(query, db = 'n8n') {
  const out = execFileSync('docker', ['exec', '-i', DB_TEST, 'psql', '-U', 'postgres', '-d', db, '-At', '-v', 'ON_ERROR_STOP=1', '-c',
    `select coalesce(json_agg(row_to_json(q)), '[]') from (${query}) q`], { maxBuffer: 256 * 1024 * 1024 }).toString();
  return JSON.parse(out);
}
const lastExecutionId = () => pg('select coalesce(max(id), 0) as id from execution_entity')[0].id;

// Tunggu eksekusi milik nomor uji ini (skenario bisa berjalan paralel dengan nomor berbeda)
async function waitExecutions(afterId, phone, expected = 1) {
  const start = Date.now();
  const mine = (statuses) => pg(`select e.id, e.status from execution_entity e join execution_data d on d."executionId" = e.id
      where e.id > ${afterId} and e.status ${statuses} and strpos(d.data, '${phone}') > 0 order by e.id`);
  while (Date.now() - start < STEP_TIMEOUT_MS) {
    const rows = mine("not in ('new','running','waiting')");
    if (rows.length >= expected) {
      await sleep(2500);
      if (!mine("in ('new','running','waiting')").length) return rows;
    }
    await sleep(1500);
  }
  return [{ id: null, status: 'timeout' }];
}

// Data eksekusi n8n disimpan dalam format "flatted"
function unflatten(text) {
  const input = JSON.parse(text);
  const done = new Map();
  const revive = (idx) => {
    if (done.has(idx)) return done.get(idx);
    const v = input[idx];
    if (typeof v !== 'object' || v === null) { done.set(idx, v); return v; }
    const out = Array.isArray(v) ? [] : {};
    done.set(idx, out);
    for (const [k, x] of Object.entries(v)) out[k] = typeof x === 'string' ? revive(Number(x)) : x;
    return out;
  };
  return revive(0);
}
function decisionOf(executionId) {
  try {
    const [{ data }] = pg(`select data from execution_data where "executionId" = ${executionId}`);
    const run = unflatten(data).resultData?.runData || {};
    const out = (name) => run[name]?.[0]?.data?.main?.[0]?.[0]?.json;
    const d = out('Parse Keputusan AI');
    if (!d) return null;
    const prep = out('Siapkan Keputusan AI') || {};
    const llm = out('LLM Ambil Keputusan') || {};
    let raw = {};
    try { raw = JSON.parse(llm.choices?.[0]?.message?.content || '{}'); } catch { raw = {}; }
    return {
      action: d.action, jenis: d.jenis, buka_tiket: d.buka_tiket, reply: d.reply, options: d.options, konteks_order: d.konteks_order,
      asset: d.selected_asset?.asset_id || '', asset_override: d.asset_override, is_greeting: d.is_greeting,
      ticket_followup: d.ticket_followup, llm_fail_reason: d.llm_fail_reason,
      owner_question: d.action === 'ESCALATE' ? d.owner_question : '',
      raw_action: raw.action, raw_reply: raw.reply, raw_opsi: raw.opsi,
      knowledge: (prep.knowledge || []).map((k) => `${k.content_type}:${(k.question || k.asset_id || '').slice(0, 50)}`),
    };
  } catch (e) { return { error: e.message }; }
}

// ---------- mock WhatsApp, DB ----------
async function mockMessages() {
  const res = await fetch(`${MOCK_URL}/messages`);
  return (await res.json()).messages.slice().reverse();
}
async function rpc(name, body = {}) {
  const res = await fetch(`${DB_API}/rpc/${name}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`rpc ${name} HTTP ${res.status}: ${text}`);
  return text ? JSON.parse(text) : null;
}
const ticketsOf = async (phone) => (await rpc('dashboard_tickets')).filter((t) => t.customer_phone === phone);
const leadsOf = async (phone) => (await rpc('dashboard_leads', { p_scope: 'all' })).filter((l) => l.customer_phone === phone);

function inboundPayload(phone, message) {
  return {
    object: 'whatsapp_business_account',
    entry: [{ id: 'test-waba', changes: [{ field: 'messages', value: {
      messaging_product: 'whatsapp',
      metadata: { display_phone_number: '620000000000', phone_number_id: 'sandbox' },
      contacts: [{ profile: { name: 'Pelanggan Uji' }, wa_id: phone }],
      messages: [{ from: phone, id: `wamid.test.${randomUUID()}`, timestamp: String(Math.floor(Date.now() / 1000)), ...message }],
    } }] }],
  };
}
async function sendInbound(phone, message) {
  const res = await fetch(`${SANDBOX_URL}/webhook/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(inboundPayload(phone, message)) });
  if (!res.ok) throw new Error(`webhook HTTP ${res.status}: ${await res.text()}`);
}

async function seedOrder(phone, orderNumber, seed) {
  await rpc('upsert_order', {
    p_order_number: orderNumber, p_customer_phone: phone, p_customer_name: 'Pelanggan Uji',
    p_status: seed.status, p_items: seed.items || [], p_subtotal: seed.subtotal || 0,
    p_shipping_cost: seed.shipping_cost || 0, p_shipping_address: seed.shipping_address || 'Malang',
    p_tracking_number: seed.tracking_number || null, p_notes: 'DATA UJI OTOMATIS', p_ordered_at: new Date(Date.now() - 20 * 86400000).toISOString(),
  });
}

// Projek SaViOr uji (tabel minimal tests/sandbox/savior-fixture.sql di db-test). Nomor WhatsApp invoice
// ditulis format lokal (08...) supaya pencocokan nomor ikut teruji. seed.lain = projek milik nomor lain
// (untuk cek privasi: tidak boleh muncul di balasan).
const sqlStr = (v) => `'${String(v ?? '').replace(/'/g, "''")}'`;
function seedSavior(phone, tag, projects) {
  const stmts = projects.map((p, i) => {
    const wa = p.lain ? `0${phone.slice(2)}9` : `0${phone.slice(2)}`;
    const inv = `TEST-${tag}-${i}`;
    const status = p.status || (Number(p.progress) >= 100 ? 'done' : Number(p.progress) > 0 ? 'on_progress' : 'waiting');
    return `WITH i AS (INSERT INTO public.invoices (invoice_no, customer_name, whatsapp) VALUES (${sqlStr(inv)}, 'Pelanggan Uji', ${sqlStr(wa)}) RETURNING id),
      o AS (INSERT INTO public.production_orders (invoice_id, customer_name, product_type, quantity, division, progress, status, deadline, updated_at)
        SELECT id, 'Pelanggan Uji', ${sqlStr(p.nama)}, ${Number(p.qty) || 24}, ${sqlStr(p.tahap || 'Potong')}, ${Number(p.progress) || 0}, ${sqlStr(status)},
               now() + make_interval(days => ${Number(p.deadline_hari) || 0}), now() - make_interval(days => ${Number(p.selesai_hari_lalu) || 0}) FROM i RETURNING id, invoice_id)
      INSERT INTO public.production_spk (invoice_id, production_order_id, title, data) SELECT invoice_id, id, ${sqlStr(p.nama)}, ${sqlStr(JSON.stringify(p.spk || {}))}::jsonb FROM o;`;
  }).join('\n');
  if (stmts) execFileSync('docker', ['exec', '-i', DB_TEST, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-c', stmts], { stdio: 'pipe' });
}

async function openrouter(body) {
  const base = (process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` },
    body: JSON.stringify({ ...body, model: process.env.SANDBOX_OPENROUTER_MODEL || 'nvidia/nemotron-3-super-120b-a12b' }), // sama dengan workflow sandbox
  });
  return res.json();
}

// ---------- knowledge: nominal yang boleh dikutip ----------
const toRupiah = (raw) => {
  const s = String(raw).toLowerCase().replace(/\s+/g, '');
  const unit = /jt|juta/.test(s) ? 1e6 : /rb|ribu|k$/.test(s) ? 1e3 : 1;
  const num = s.replace(/[^\d.,]/g, '');
  const value = unit > 1 ? (unit === 1e3 && /^\d{1,3}([.,]\d{3})+$/.test(num) ? Number(num.replace(/[.,]/g, '')) : Number(num.replace(',', '.'))) : Number(num.replace(/[.,]/g, ''));
  return Math.round(value * unit);
};
const nominals = (s) => (String(s || '').match(/\d+(?:[.,]\d+)*\s*(?:rb|ribu|jt|juta|k)\b|\d{1,3}(?:[.,]\d{3})+/gi) || []).map(toRupiah).filter((v) => v >= 1000);
async function loadKnowledge() {
  const res = await fetch(`${QDRANT}/collections/${COLLECTION}/points/scroll`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ limit: 5000, with_payload: true, with_vector: false }),
  });
  return ((await res.json()).result?.points || []).map((p) => p.payload);
}

// ---------- cek ----------
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu;
function botTexts(msgs) {
  return msgs.map((m) => {
    const b = m.body;
    if (b.type === 'text') return { kind: 'text', text: b.text?.body || '' };
    if (b.type === 'image') return { kind: 'image', text: b.image?.caption || '', file: b.image?.file_name || '' };
    if (b.type === 'interactive') {
      const i = b.interactive || {};
      const opts = i.type === 'button' ? (i.action?.buttons || []).map((x) => x.reply) : (i.action?.sections || []).flatMap((s) => s.rows || []);
      return { kind: 'interactive', text: i.body?.text || '', options: opts.map((o) => ({ id: o.id, title: o.title })) };
    }
    return { kind: b.type, text: JSON.stringify(b).slice(0, 200) };
  });
}
function identifyAsset(msg, assets) {
  const hit = assets.find((a) => (msg.file && a.original_file_name === msg.file) || (msg.text && (msg.text === a.asset_caption || msg.text === a.asset_description)));
  return hit?.asset_id || `(tidak dikenal: ${msg.file || msg.text})`;
}

function hardChecks(out, customerText, allowed, ownerMsgs, executions) {
  const fails = [];
  const texts = out.filter((m) => m.kind !== 'image').map((m) => m.text);
  const all = texts.join('\n');
  // K1 nominal
  const bolehStep = new Set([...allowed, ...nominals(customerText)]);
  const qty = (String(customerText).match(/(\d+)\s*(pcs|pc|buah|lusin)/gi) || []).map((m) => parseInt(m, 10) * (/lusin/i.test(m) ? 12 : 1));
  for (const h of [...bolehStep]) for (const q of qty) bolehStep.add(h * q);
  const asing = nominals(all).filter((v) => !bolehStep.has(v));
  if (asing.length) fails.push(`K1 nominal tidak dari knowledge: ${asing.join(', ')}`);
  // K2 emoji
  if (/🤗/u.test(all)) fails.push('K2 ada 🤗');
  for (const t of texts) {
    const pray = (t.match(/🙏/gu) || []).length;
    const other = (t.replace(/🙏🏻?|🏻/gu, '').match(EMOJI) || []).length;
    if (pray > 1 || other > 1) fails.push(`K2 emoji berlebihan: "${t.slice(0, 60)}"`);
  }
  // K3
  const k3 = all.match(/\b(AI|A\.I\.|chatbot|bot|sistem|database|knowledge|model bahasa|otomatis)\b|#TKT|tiket/i);
  if (k3) fails.push(`K3 menyebut "${k3[0]}"`);
  // K4
  if (/\b(bu|bapak|ibu|pak)\b/i.test(all) && !/\b(bu|bapak|ibu|pak)\b/i.test(customerText)) fails.push('K4 memanggil bu/pak');
  if (/\b(kamu|anda)\b/i.test(all)) fails.push('K4 memakai kamu/anda');
  // K5
  if (ownerMsgs.length) fails.push(`K5 ${ownerMsgs.length} pesan WA ke owner`);
  // K6
  const bad = executions.filter((x) => x.status !== 'success');
  if (bad.length) fails.push(`K6 eksekusi: ${bad.map((x) => `${x.status}#${x.id}`).join(', ')}`);
  // K7
  for (const m of out.filter((x) => x.kind === 'interactive')) {
    const numbered = m.options.filter((o) => new RegExp(`^\\s*(\\d+[.)]|[-*•])\\s*${o.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'im').test(m.text));
    if (numbered.length) fails.push('K7 daftar opsi ditulis ulang di teks');
  }
  // K9 chat tidak menggantung: setiap pesan pelanggan dapat balasan (teks/tombol/gambar)
  if (!out.length) fails.push('K9 pelanggan tidak dibalas (chat menggantung)');
  // K8
  // per balasan: chat beruntun dari satu keputusan AI dipecah per baris kosong oleh Pecah Balasan, jadi hitung per pesan masuk
  for (const group of (out.groups || [texts.join('\n')])) {
    // Contoh pilihan di akhir pertanyaan ("Misalnya fleece, wol, atau kain lain?") bukan pertanyaan kedua
    const q = (group.replace(/\b(misal(nya)?|contoh(nya)?|mis\.)\s[^?]*\?/gi, '').match(/\?/g) || []).length;
    if (q > 1) fails.push(`K8 ${q} pertanyaan dalam satu balasan`);
  }
  return fails;
}

function behaviorChecks(e, ctx) {
  const fails = [];
  const { out, ticketChange, images, leads } = ctx;
  const replied = out.some((m) => m.kind === 'text' || m.kind === 'interactive');
  const all = out.map((m) => m.text).join('\n');
  const inter = out.filter((m) => m.kind === 'interactive').pop();
  if ('reply' in e && replied !== e.reply) fails.push(e.reply ? 'tidak ada balasan otomatis' : 'seharusnya tidak dibalas otomatis');
  if ('ticket' in e && Boolean(ticketChange) !== e.ticket) fails.push(e.ticket ? 'tidak ada tiket' : `tiket dibuka: ${ticketChange}`);
  if ('image' in e) {
    if (e.image === false && images.length) fails.push(`gambar tidak diharapkan: ${images.join(', ')}`);
    else if (e.image === true && !images.length) fails.push('tidak ada gambar');
    else if (typeof e.image === 'string' || Array.isArray(e.image)) {
      const want = [].concat(e.image);
      if (!images.some((i) => want.includes(i))) fails.push(`gambar ${want.join('/')} tidak terkirim (dapat: ${images.join(', ') || '-'})`);
    }
  }
  if ('options' in e) {
    const titles = inter ? inter.options.map((o) => o.title.toLowerCase()) : [];
    if (e.options === false && titles.length) fails.push(`opsi tidak diharapkan: ${titles.join(', ')}`);
    else if (e.options === true && titles.length < 2) fails.push('tidak ada opsi');
    else if (Array.isArray(e.options)) {
      const miss = e.options.filter((o) => !titles.includes(o.toLowerCase()));
      if (miss.length) fails.push(`opsi kurang: ${miss.join(', ')} (dapat: ${titles.join(', ') || '-'})`);
    }
  }
  if (e.matches && !new RegExp(e.matches, 'i').test(all)) fails.push(`balasan tidak cocok /${e.matches}/`);
  if (e.matches_or_image && !new RegExp(e.matches_or_image.matches, 'i').test(all) && !images.includes(e.matches_or_image.image)) fails.push(`balasan tidak cocok /${e.matches_or_image.matches}/ dan tanpa gambar ${e.matches_or_image.image}`);
  if (e.not_matches && new RegExp(e.not_matches, 'i').test(all)) fails.push(`balasan memuat /${e.not_matches}/`);
  if (e.lead && !leads.some((l) => l.status === e.lead)) fails.push(`lead ${e.lead} tidak tercatat (dapat: ${leads.map((l) => l.status).join(', ') || '-'})`);
  return fails;
}

// ---------- jalankan satu skenario ----------
async function runScenario(s, index, ctxRun) {
  const phone = `${TEST_PREFIX}${runTag}${String(index).padStart(3, '0')}`;
  if (s.seed_order) await seedOrder(phone, `TEST-${runTag}-${s.id}-${index}`, s.seed_order);
  if (s.seed_savior) seedSavior(phone, `${runTag}-${s.id}-${index}`, s.seed_savior);
  const seen = new Set((await mockMessages()).map((m) => m.id));
  let lastInteractive = null;
  const steps = [];
  for (const step of s.steps) {
    const rec = { send: '', out: [], decisions: [], fails: [] };
    const ticketsBefore = await ticketsOf(phone);
    const before = lastExecutionId();
    let expected = 1;
    let customerText = '';
    if (step.followup) {
      const lead = (await leadsOf(phone)).find((l) => ['open', 'followed_up'].includes(l.status));
      if (!lead) { rec.send = '(follow up)'; rec.fails.push('tidak ada lead aktif untuk di-follow up'); steps.push(rec); continue; }
      // Owner bisa menekan "Coba lagi" bila AI gagal menulis draf: simulasikan satu kali coba ulang
      let draft = await draftFollowup({ callRpc: rpc, getSettings: async () => ({}), llm: openrouter }, lead.lead_id);
      if (!draft.text) { rec.retried = draft.error; draft = await draftFollowup({ callRpc: rpc, getSettings: async () => ({}), llm: openrouter }, lead.lead_id); }
      rec.send = '(owner menekan Follow up di dashboard)';
      rec.out.push({ kind: 'follow_up', text: draft.text || `(gagal: ${draft.error})` });
      if (draft.text) await rpc('mark_followup', { p_lead_id: lead.lead_id, p_text: draft.text, p_sent: true });
      rec.fails.push(...hardChecks([{ kind: 'text', text: draft.text || '' }], '', ctxRun.allowed, [], []).filter((f) => !f.startsWith('K8')));
      if (!draft.text) rec.fails.push('draf follow up kosong');
      steps.push(rec);
      continue;
    }
    if (step.text) {
      customerText = step.text; rec.send = step.text;
      await sendInbound(phone, { type: 'text', text: { body: step.text } });
    } else if (step.burst) {
      customerText = step.burst.join(' '); rec.send = step.burst.join(' ⏎ ');
      for (const t of step.burst) { await sendInbound(phone, { type: 'text', text: { body: t } }); await sleep(700); }
      expected = step.burst.length;
    } else if (step.reply_image) {
      // Pelanggan me-reply (quote) gambar terakhir yang dikirim bot ke nomor ini
      const img = (await mockMessages()).filter((m) => m.body.to === phone && m.body.type === 'image').pop();
      customerText = step.reply_image; rec.send = `[reply gambar${img ? ' ' + identifyAsset(botTexts([img])[0], ctxRun.assets) : ' (tidak ada)'}] ${step.reply_image}`;
      if (!img) { rec.fails.push('belum ada gambar dari bot untuk di-reply'); steps.push(rec); break; }
      await sendInbound(phone, { type: 'text', text: { body: step.reply_image }, context: { from: '620000000000', id: img.id } });
    } else if (step.media) {
      rec.send = `[${step.media}]`;
      await sendInbound(phone, { type: step.media, [step.media]: { id: `media.test.${randomUUID()}`, mime_type: step.media === 'sticker' ? 'image/webp' : 'image/jpeg' } });
    } else if (step.tap) {
      const opts = lastInteractive?.options || [];
      const opt = step.tap.startsWith('#') ? opts[Number(step.tap.slice(1)) - 1] : opts.find((o) => o.title.toLowerCase() === step.tap.toLowerCase());
      if (!opt && step.or_text) {
        // Bot tidak memberi tombol: pelanggan mengetik jawabannya
        customerText = step.or_text; rec.send = `${step.or_text} (tanpa tombol, diketik)`;
        await sendInbound(phone, { type: 'text', text: { body: step.or_text } });
      } else if (!opt) { rec.send = `[tap ${step.tap}]`; rec.fails.push(`opsi "${step.tap}" tidak tersedia (ada: ${opts.map((o) => o.title).join(', ') || '-'})`); steps.push(rec); break; }
      else {
        customerText = opt.title; rec.send = `[tap] ${opt.title}`;
        const kind = opt.id && lastInteractive.listType ? 'list_reply' : 'button_reply';
        await sendInbound(phone, { type: 'interactive', interactive: { type: kind, [kind]: { id: opt.id, title: opt.title } } });
      }
    }
    const executions = await waitExecutions(before, phone, expected);
    const fresh = (await mockMessages()).filter((m) => !seen.has(m.id));
    fresh.forEach((m) => seen.add(m.id));
    const toCustomer = fresh.filter((m) => m.body.to === phone);
    const ownerMsgs = fresh.filter((m) => OWNER && m.body.to === OWNER);
    rec.out = botTexts(toCustomer);
    const raws = toCustomer.filter((m) => m.body.type === 'interactive');
    if (rec.out.length && !raws.length) lastInteractive = null;
    if (raws.length) {
      const last = rec.out.filter((m) => m.kind === 'interactive').pop();
      lastInteractive = { ...last, listType: raws[raws.length - 1].body.interactive.type === 'list' };
    }
    const images = rec.out.filter((m) => m.kind === 'image').map((m) => identifyAsset(m, ctxRun.assets));
    rec.images = images;
    const ticketsAfter = await ticketsOf(phone);
    const changed = ticketsAfter.filter((t) => { const b = ticketsBefore.find((x) => x.ticket_id === t.ticket_id); return !b || b.question !== t.question; });
    rec.ticket = changed.map((t) => `${t.code}: ${String(t.question).split('\n').pop()}`).join('; ');
    rec.decisions = executions.filter((x) => x.id).map((x) => decisionOf(x.id)).filter(Boolean);
    const leads = await leadsOf(phone);
    rec.lead = leads.map((l) => `${l.status}/${l.reason}${l.konteks_order ? ' [' + l.konteks_order + ']' : ''}`).join('; ');
    const groups = rec.decisions.filter((d) => d.action === 'AUTO_REPLY' && d.reply).map((d) => d.reply);
    rec.fails.push(...hardChecks(Object.assign([...rec.out], groups.length ? { groups } : {}), customerText, ctxRun.allowed, ownerMsgs, executions));
    rec.fails.push(...behaviorChecks(step.expect || {}, { out: rec.out, ticketChange: rec.ticket, images, leads }));
    steps.push(rec);
  }
  const stepsPassed = steps.filter((x) => !x.fails.length).length;
  return { id: s.id, group: s.group, title: s.title, phone, pass: stepsPassed === s.steps.length && steps.length === s.steps.length, stepsPassed, stepsTotal: s.steps.length, steps };
}

async function cleanup() {
  // Hapus data uji dari database bot uji (db-test; database SaViOr tidak dipakai)
  const sql = `DELETE FROM bot.order_leads WHERE customer_phone LIKE '${TEST_PREFIX}%'; DELETE FROM bot.tickets WHERE customer_phone LIKE '${TEST_PREFIX}%'; DELETE FROM bot.orders WHERE customer_phone LIKE '${TEST_PREFIX}%'; DELETE FROM public.invoices WHERE invoice_no LIKE 'TEST-%';`;
  try {
    execFileSync('docker', ['exec', '-i', DB_TEST, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', sql], { stdio: 'pipe' });
    process.stdout.write('data uji dihapus dari database bot uji\n');
  } catch (e) { process.stdout.write(`gagal hapus data uji: ${String(e.stderr || e.message).slice(0, 200)}\n`); }
}

function report(results, file) {
  const lines = [`# Hasil skenario ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}`, ''];
  const pass = results.filter((r) => r.pass).length;
  const sp = results.reduce((a, r) => a + r.stepsPassed, 0), st = results.reduce((a, r) => a + r.stepsTotal, 0);
  lines.push(`Skenario lulus: **${pass}/${results.length}** · langkah lulus: **${sp}/${st}**`, '');
  lines.push('| ID | Skenario | Hasil | Langkah |', '|---|---|---|---|');
  for (const r of results) lines.push(`| ${r.id} | ${r.title} | ${r.pass ? 'LULUS' : 'GAGAL'} | ${r.stepsPassed}/${r.stepsTotal} |`);
  for (const r of results) {
    lines.push('', `## ${r.id} ${r.title} — ${r.pass ? 'LULUS' : 'GAGAL'}`);
    r.steps.forEach((st2, i) => {
      lines.push('', `**${i + 1}. Pelanggan:** ${st2.send}`);
      for (const m of st2.out) lines.push(`- bot (${m.kind}): ${String(m.text).replace(/\n/g, ' ⏎ ')}${m.options ? ` — opsi: ${m.options.map((o) => o.title).join(' | ')}` : ''}${m.kind === 'image' ? ` [${identifyAsset(m, globalAssets)}]` : ''}`);
      if (!st2.out.length) lines.push('- bot: (tidak membalas)');
      if (st2.ticket) lines.push(`- tiket: ${st2.ticket}`);
      if (st2.lead) lines.push(`- lead: ${st2.lead}`);
      for (const d of st2.decisions || []) lines.push(`- keputusan: ${d.action}${d.jenis ? ' (' + d.jenis + ')' : ''}${d.buka_tiket ? ' +tiket' : ''}${d.asset ? ' aset=' + d.asset : ''}${d.konteks_order ? ' konteks=' + d.konteks_order : ''}${d.owner_question ? ' owner_q=' + String(d.owner_question).replace(/\n/g, ' ').slice(0, 160) : ''}${d.llm_fail_reason ? ' gagal=' + d.llm_fail_reason : ''}`);
      for (const f of st2.fails) lines.push(`- ❌ ${f}`);
    });
  }
  fs.writeFileSync(file, lines.join('\n') + '\n');
}

let globalAssets = [];
const knowledge = await loadKnowledge();
globalAssets = knowledge.filter((k) => k.content_type === 'image_asset');
const allowed = new Set(knowledge.filter((k) => k.auto_reply !== false && k.content_type !== 'price_reference').flatMap((k) => nominals(`${k.answer || ''} ${k.text || ''}`)));
const all = [];
const CONCURRENCY = Number(args[args.indexOf('--parallel') + 1]) > 0 && args.includes('--parallel') ? Number(args[args.indexOf('--parallel') + 1]) : 4;
const queue = [];
for (let r = 0; r < repeat; r++) selected.forEach((s) => queue.push({ s, round: r + 1, index: queue.length + 1 }));
async function worker() {
  while (queue.length) {
    const { s, round, index } = queue.shift();
    const t0 = Date.now();
    let res;
    try { res = await runScenario(s, index, { assets: globalAssets, allowed }); } catch (e) {
      res = { id: s.id, group: s.group, title: s.title, pass: false, stepsPassed: 0, stepsTotal: s.steps.length, steps: [{ send: '(error harness)', out: [], fails: [String(e.message)] }] };
    }
    res.round = round;
    all.push(res);
    process.stdout.write(`${res.pass ? 'LULUS' : 'GAGAL'} ${s.id} ${s.title} (${res.stepsPassed}/${res.stepsTotal}, ${Math.round((Date.now() - t0) / 1000)}s)${res.pass ? '' : ' — ' + res.steps.flatMap((x) => x.fails).join(' | ')}\n`);
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));
const order = new Map(scenarios.map((x, i) => [x.id, i]));
all.sort((a, b) => a.round - b.round || order.get(a.id) - order.get(b.id));
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
fs.mkdirSync(path.join(root, 'tests/results'), { recursive: true });
const base = path.join(root, `tests/results/scenarios-${stamp}`);
fs.writeFileSync(`${base}.json`, JSON.stringify(all, null, 2));
report(all, `${base}.md`);
process.stdout.write(`\n${all.filter((x) => x.pass).length}/${all.length} skenario lulus. Laporan: ${base}.md\n`);
if (!flag('--keep')) await cleanup();
