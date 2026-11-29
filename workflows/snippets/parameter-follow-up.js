// Siapkan Parameter Follow Up: dari jadwal (cron) atau tombol "Follow up sekarang" di dashboard.
// Sumber kode untuk node Code "Siapkan Parameter" di workflows/follow-up-order.json
// (tes: node tests/follow-up-order.test.mjs).
//
// Env (semua opsional):
//   FOLLOWUP_ENABLED     true/false  cron aktif (default true; tombol dashboard tetap jalan)
//   FOLLOWUP_AFTER_DAYS  3           follow up setelah N hari tanpa aktivitas (boleh desimal, mis. 0.5)
//   FOLLOWUP_MAX         1           maksimal follow up otomatis per lead
//   FOLLOWUP_HOURS       9-19        jam kirim (zona GENERIC_TIMEZONE), supaya tidak mengirim malam hari
//   FOLLOWUP_BATCH       20          maksimal lead per jalan

const item = $input.first().json || {};
const getEnv = (key, fallback = '') => {
  try { const v = $env[key]; return v === undefined || v === null || String(v).trim() === '' ? fallback : String(v).trim(); } catch (e) { return fallback; }
};
const angka = (v, d) => { const n = Number(String(v).replace(',', '.')); return Number.isFinite(n) && n >= 0 ? n : d; };
const days = angka(getEnv('FOLLOWUP_AFTER_DAYS', '3'), 3);
const max = Math.floor(angka(getEnv('FOLLOWUP_MAX', '1'), 1));
const batch = Math.max(1, Math.floor(angka(getEnv('FOLLOWUP_BATCH', '20'), 20)));
const enabled = !/^(false|0|off|no|tidak)$/i.test(getEnv('FOLLOWUP_ENABLED', 'true'));
const tz = getEnv('GENERIC_TIMEZONE', 'Asia/Jakarta');
const jam = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: tz }).format(new Date())) % 24;
const rentang = getEnv('FOLLOWUP_HOURS', '9-19').match(/^(\d{1,2})\s*-\s*(\d{1,2})$/);
const [mulai, selesai] = rentang ? [Number(rentang[1]), Number(rentang[2])] : [9, 19];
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

return [{ json: { run, reason, source: fromWebhook ? 'dashboard' : 'jadwal', p_days: days, p_max: max, p_lead_id: leadId, p_limit: batch } }];
