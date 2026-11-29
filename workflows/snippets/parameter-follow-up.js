// Siapkan Parameter Follow Up: dari jadwal (cron) atau tombol "Follow up sekarang" di dashboard.
// Sumber kode untuk node Code "Siapkan Parameter" di workflows/follow-up-order.json
// (tes: node tests/follow-up-order.test.mjs).
//
// Pengaturan diambil dari menu Pengaturan dashboard (tabel bot.settings key 'followup', dibaca
// node "DB Pengaturan Follow Up" sebagai input node ini). Nilai yang kosong memakai env:
//   enabled       FOLLOWUP_ENABLED     true   cron aktif (tombol dashboard tetap jalan)
//   after_days    FOLLOWUP_AFTER_DAYS  3      follow up setelah N hari tanpa aktivitas (boleh desimal)
//   max           FOLLOWUP_MAX         1      maksimal follow up per lead
//   hours_start   FOLLOWUP_HOURS       9-19   jam kirim (zona GENERIC_TIMEZONE)
//   hours_end
//   batch         FOLLOWUP_BATCH       20     maksimal lead per jalan
//   template      WA_FOLLOWUP_TEMPLATE        nama template WhatsApp (wajib untuk > 24 jam)
//   template_lang WA_FOLLOWUP_TEMPLATE_LANG id

// Item pemicu: webhook dashboard (headers + body) atau jadwal
let item = {};
try { item = $('Webhook Follow Up Sekarang').first().json || {}; } catch (e) { item = {}; }
// Pengaturan dari dashboard (gagal baca DB -> pakai env)
const raw = $input.first().json || {};
const db = (raw && typeof raw.value === 'object' && raw.value) || {};
const getEnv = (key, fallback = '') => {
  try { const v = $env[key]; return v === undefined || v === null || String(v).trim() === '' ? fallback : String(v).trim(); } catch (e) { return fallback; }
};
const pilih = (key, envKey, fallback) => (db[key] !== undefined && db[key] !== null && String(db[key]).trim() !== '' ? String(db[key]).trim() : getEnv(envKey, fallback));
const angka = (v, d) => { const n = Number(String(v).replace(',', '.')); return Number.isFinite(n) && n >= 0 ? n : d; };
const days = angka(pilih('after_days', 'FOLLOWUP_AFTER_DAYS', '3'), 3);
const max = Math.floor(angka(pilih('max', 'FOLLOWUP_MAX', '1'), 1));
const batch = Math.max(1, Math.floor(angka(pilih('batch', 'FOLLOWUP_BATCH', '20'), 20)));
const enabled = !/^(false|0|off|no|tidak)$/i.test(pilih('enabled', 'FOLLOWUP_ENABLED', 'true'));
const template = pilih('template', 'WA_FOLLOWUP_TEMPLATE', '');
const templateLang = pilih('template_lang', 'WA_FOLLOWUP_TEMPLATE_LANG', 'id');
const tz = getEnv('GENERIC_TIMEZONE', 'Asia/Jakarta');
const jam = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: tz }).format(new Date())) % 24;
const rentang = getEnv('FOLLOWUP_HOURS', '9-19').match(/^(\d{1,2})\s*-\s*(\d{1,2})$/);
const jamDb = (k) => (db[k] !== undefined && db[k] !== null && String(db[k]).trim() !== '' && Number.isInteger(Number(db[k])) ? Number(db[k]) : null);
const mulai = jamDb('hours_start') ?? (rentang ? Number(rentang[1]) : 9);
const selesai = jamDb('hours_end') ?? (rentang ? Number(rentang[2]) : 19);
const dalamJam = mulai <= selesai ? jam >= mulai && jam < selesai : jam >= mulai || jam < selesai;

const fromWebhook = Boolean(item.headers || item.body);
let run = false;
let reason = '';
let leadId = null;
if (fromWebhook) {
  const secret = getEnv('DASHBOARD_SEND_SECRET');
  const given = String(item.headers?.['x-dashboard-secret'] || '');
  leadId = String(item.body?.lead_id || '').trim();
  if (!secret || given !== secret) reason = 'secret dashboard tidak cocok';
  else if (!/^[0-9a-f-]{36}$/i.test(leadId)) reason = 'lead_id tidak valid';
  else run = true;
  if (!run) leadId = null;
} else if (!enabled) {
  reason = 'FOLLOWUP_ENABLED=false';
} else if (!dalamJam) {
  reason = 'di luar jam kirim ' + mulai + '-' + selesai + ' (sekarang jam ' + jam + ')';
} else {
  run = true;
}

return [{ json: { run, reason, source: fromWebhook ? 'dashboard' : 'jadwal', p_days: days, p_max: max, p_lead_id: leadId, p_limit: batch, template, template_lang: templateLang } }];
