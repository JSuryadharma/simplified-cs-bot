// Follow up order yang terhenti, dijalankan oleh backend dashboard (bukan cron n8n).
//
// Alur satu putaran (runFollowups):
//   1. baca pengaturan (menu Pengaturan / bot.settings, default .env),
//   2. ambil lead jatuh tempo dari rpc followup_due (lead diam >= N hari, belum order,
//      tidak ada tiket menunggu owner, follow up < maks),
//   3. minta OpenRouter menulis pesan follow up (bahasa natural, bukan template tetap),
//   4. kirim lewat endpoint n8n "followup/send" (hanya pengiriman WhatsApp; token WhatsApp
//      tetap di credential n8n "WhatsApp account"),
//   5. catat hasil di rpc mark_followup (gagal pun dicatat, beserta draf pesannya).
//
// Aturan 24 jam WhatsApp: pesan biasa hanya boleh dalam 24 jam sejak chat terakhir pelanggan.
// Lewat itu wajib template yang disetujui Meta (nama template di menu Pengaturan); tanpa
// template pesan tidak dikirim dan drafnya tampil di dashboard.
//
// Fungsi murni (shouldRunNow, buildPrompt, cleanMessage, buildPayload, readSendResult) diuji di
// tests/follow-up-order.test.mjs.

const OFF = /^(false|0|off|no|tidak)$/i;

export function hourIn(tz, date = new Date()) {
  return Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: tz }).format(date)) % 24;
}

// Jadwal otomatis boleh jalan? (tombol manual tidak memakai cek ini)
export function shouldRunNow(settings, tz, date = new Date()) {
  if (!settings.enabled || OFF.test(String(settings.enabled))) return { run: false, reason: 'follow up otomatis dimatikan' };
  const jam = hourIn(tz, date);
  const mulai = Number(settings.hours_start);
  const selesai = Number(settings.hours_end);
  const dalam = mulai <= selesai ? jam >= mulai && jam < selesai : jam >= mulai || jam < selesai;
  return dalam ? { run: true, reason: '' } : { run: false, reason: `di luar jam kirim ${mulai}-${selesai} (sekarang jam ${jam})` };
}

// ---------- Pengaturan follow up (menu Pengaturan) ----------
// Semua angka bilangan bulat. Batas yang sama dipakai form dashboard (min/max input).
export const SETTING_LIMITS = {
  after_days: { min: 1, max: 60, label: 'Follow up setelah (hari)' },
  max: { min: 0, max: 10, label: 'Maksimal follow up' },
  hours_start: { min: 0, max: 23, label: 'Jam kirim mulai' },
  hours_end: { min: 1, max: 24, label: 'Jam kirim sampai' },
};
const FALLBACK = { enabled: true, after_days: 3, max: 1, hours_start: 9, hours_end: 19, template: '', template_lang: 'id' };
export const SETTING_KEYS = Object.keys(FALLBACK);

// Bilangan bulat dari angka atau teks angka ("3"); selain itu (2.01, "2,5", "", "3e1") -> NaN
export function toInt(x) {
  if (typeof x === 'number') return Number.isInteger(x) ? x : NaN;
  const s = String(x ?? '').trim();
  return /^\d+$/.test(s) ? Number(s) : NaN;
}
const inRange = (k, n) => Number.isInteger(n) && n >= SETTING_LIMITS[k].min && n <= SETTING_LIMITS[k].max;
const validTemplate = (t) => /^[a-z0-9_]{1,512}$/.test(t);
const validLang = (l) => /^[a-z]{2,3}(_[A-Z]{2})?$/.test(l);

// Default dari .env; nilai .env yang tidak valid (mis. desimal) diganti nilai bawaan.
export function envDefaults(env = {}) {
  const d = { ...FALLBACK };
  if (env.FOLLOWUP_ENABLED !== undefined && String(env.FOLLOWUP_ENABLED).trim() !== '') d.enabled = !OFF.test(String(env.FOLLOWUP_ENABLED).trim());
  const pick = (k, raw) => { const n = toInt(raw); if (inRange(k, n)) d[k] = n; };
  pick('after_days', env.FOLLOWUP_AFTER_DAYS);
  pick('max', env.FOLLOWUP_MAX);
  const hours = String(env.FOLLOWUP_HOURS || '').match(/^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/);
  if (hours && Number(hours[1]) !== Number(hours[2])) { pick('hours_start', hours[1]); pick('hours_end', hours[2]); }
  const template = String(env.WA_FOLLOWUP_TEMPLATE || '').trim();
  if (validTemplate(template)) d.template = template;
  const lang = String(env.WA_FOLLOWUP_TEMPLATE_LANG || '').trim();
  if (validLang(lang)) d.template_lang = lang;
  return d;
}

// Nilai yang berlaku = default .env ditimpa nilai tersimpan yang valid. Nilai tersimpan lama yang
// tidak valid (mis. 2.01 dari versi sebelumnya) diabaikan sehingga memakai default.
export function effectiveSettings(defaults, saved = {}) {
  const e = { ...defaults };
  const s = saved && typeof saved === 'object' ? saved : {};
  if (typeof s.enabled === 'boolean') e.enabled = s.enabled;
  for (const k of Object.keys(SETTING_LIMITS)) {
    const n = toInt(s[k]);
    if (inRange(k, n)) e[k] = n;
  }
  if (typeof s.template === 'string' && (s.template.trim() === '' || validTemplate(s.template.trim()))) e.template = s.template.trim() || defaults.template;
  if (typeof s.template_lang === 'string' && validLang(s.template_lang.trim())) e.template_lang = s.template_lang.trim();
  if (e.hours_start === e.hours_end) { e.hours_start = defaults.hours_start; e.hours_end = defaults.hours_end; }
  return e;
}

// Validasi isian menu Pengaturan -> { value } atau { error }. Semua angka wajib bilangan bulat.
export function validateSettings(body = {}) {
  const v = {};
  const errors = [];
  for (const [k, lim] of Object.entries(SETTING_LIMITS)) {
    const raw = body[k];
    if (raw === undefined || raw === null || String(raw).trim() === '') { errors.push(`${lim.label} wajib diisi`); continue; }
    const n = toInt(raw);
    if (!inRange(k, n)) errors.push(`${lim.label} harus bilangan bulat ${lim.min}-${lim.max}`);
    else v[k] = n;
  }
  if (v.hours_start !== undefined && v.hours_start === v.hours_end) errors.push('Jam kirim mulai dan sampai tidak boleh sama');
  v.enabled = body.enabled === true || body.enabled === 'true';
  const template = String(body.template ?? '').trim();
  if (template && !validTemplate(template)) errors.push('Nama template hanya huruf kecil, angka, dan garis bawah (seperti di WhatsApp Manager)');
  v.template = template;
  const lang = String(body.template_lang ?? '').trim() || 'id';
  if (!validLang(lang)) errors.push('Kode bahasa template mis. id atau en_US');
  v.template_lang = lang;
  return errors.length ? { error: errors.join('. ') } : { value: v };
}

export function sendMode(lead, settings) {
  if (lead.within_24h) return 'text';
  return String(settings.template || '').trim() ? 'template' : 'none';
}

const SYSTEM = (waktu) => `Anda admin WhatsApp SaViOr (konveksi: kaos, jaket, hoodie, polo, kemeja, seragam, dll). Tugas: menulis SATU pesan follow up untuk pelanggan yang beberapa hari lalu bilang mau order tetapi percakapannya terhenti, untuk mengonfirmasi lagi apakah masih jadi.

ATURAN:
1. Bahasa Indonesia santai dan hangat seperti admin manusia, singkat (1-3 kalimat, maks 300 karakter). Panggil pelanggan "kak". Jangan menebak jenis kelamin atau usia dari nama.
2. Sebut hal spesifik yang pelanggan inginkan (dari niat_order, konteks_order, chat_terakhir) supaya tidak terasa template. Jangan mengarang detail yang tidak ada di data.
3. Akhiri dengan SATU pertanyaan ringan yang memudahkan pelanggan melanjutkan (mis. apakah masih jadi, sudah ada desain, butuh dibantu hitungkan, kapan dibutuhkan).
4. Jangan menyebut harga, diskon, promo, stok, atau tenggat yang tidak ada di data. Jangan menekan atau terkesan memaksa. Jangan menyebut AI, sistem, atau otomatis.
5. Tanpa emoji. Paling banyak satu 🙏🏻 di akhir, dan hanya kadang-kadang. Jangan pernah memakai 🤗.
6. Satu paragraf tanpa baris baru, tanpa tanda kutip pembuka/penutup, tanpa placeholder seperti [nama].
7. Bila follow_up_ke lebih dari 1, jangan mengulang kalimat follow_up_sebelumnya; buat lebih singkat dan beri ruang (mis. "kalau belum sekarang juga tidak apa-apa").
8. Bila tanpa_sapaan = true, pesan akan ditempel setelah "Halo kak," di template WhatsApp: JANGAN membuka dengan sapaan (halo/hai/pagi/siang kak), langsung ke isi. Bila tanpa_sapaan = false, buka dengan sapaan sesuai waktu (mis. "${waktu} kak").
9. Output wajib JSON sesuai schema: {"pesan": "..."}.`;

// Request OpenRouter untuk satu lead (tanpa model; ditambahkan pemanggil)
export function buildPrompt(lead, mode, { tz = 'Asia/Jakarta', now = new Date() } = {}) {
  const jam = hourIn(tz, now);
  const waktu = jam < 11 ? 'pagi' : jam < 15 ? 'siang' : jam < 18 ? 'sore' : 'malam';
  const nama = String(lead.customer_name || '').trim();
  const payload = {
    waktu,
    tanpa_sapaan: mode === 'template',
    nama_pelanggan: /^(pelanggan|customer)?\s*\d*$/i.test(nama) ? '' : nama,
    niat_order: lead.intent_text || '',
    konteks_order: lead.konteks_order || '',
    chat_terakhir_pelanggan: lead.last_customer_text || '',
    balasan_terakhir_admin: lead.last_bot_text || '',
    hari_sejak_chat_terakhir: lead.last_activity_at ? Math.max(1, Math.round((now - new Date(lead.last_activity_at)) / 86400000)) : null,
    follow_up_ke: Number(lead.followup_count || 0) + 1,
    follow_up_sebelumnya: lead.followup_count ? (lead.last_followup_text || '') : '',
  };
  return {
    temperature: 0.8,
    max_tokens: 1500,
    reasoning: { effort: 'low', exclude: true },
    messages: [
      { role: 'system', content: SYSTEM(waktu) },
      { role: 'user', content: JSON.stringify(payload) },
    ],
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'pesan_follow_up',
        strict: true,
        schema: { type: 'object', additionalProperties: false, properties: { pesan: { type: 'string' } }, required: ['pesan'] },
      },
    },
  };
}

// Ambil + rapikan pesan dari jawaban OpenRouter. Mengembalikan '' bila tidak bisa dipakai.
export function cleanMessage(response, mode) {
  const choice = response?.choices?.[0];
  if (!choice || choice.finish_reason === 'length') return '';
  let content = choice.message?.content || '';
  if (typeof content !== 'string') content = JSON.stringify(content);
  content = content.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  let pesan = '';
  try { pesan = String(JSON.parse(content).pesan || ''); } catch { pesan = /^\s*[{[]/.test(content) ? '' : content; }
  const adaDoa = /🙏/u.test(pesan);
  pesan = pesan
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}]/gu, '')
    .replace(/\[[^\]]*\]|\{\{[^}]*\}\}/g, '')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (mode === 'template') pesan = pesan.replace(/^(hal+o|hai|hi|pagi|siang|sore|malam|selamat\s+\w+)\s+(kak|ka)\b[\s,.!]*/i, '').trim();
  const MAX = 600;
  if (pesan.length > MAX) {
    const potong = pesan.slice(0, MAX);
    const akhir = Math.max(potong.lastIndexOf('. '), potong.lastIndexOf('? '), potong.lastIndexOf('! '));
    pesan = (akhir > MAX * 0.5 ? potong.slice(0, akhir + 1) : potong).trim();
  }
  if (pesan && adaDoa) pesan = pesan.replace(/[.!]?$/, '') + ' 🙏🏻';
  if (pesan) pesan = pesan.charAt(0).toUpperCase() + pesan.slice(1);
  return pesan;
}

// Payload Graph API WhatsApp (dikirim apa adanya oleh n8n followup/send)
export function buildPayload(phone, pesan, mode, settings) {
  const to = String(phone || '').replace(/\D/g, '');
  if (mode === 'template') {
    return {
      messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'template',
      template: {
        name: String(settings.template).trim(),
        language: { code: String(settings.template_lang || 'id').trim() || 'id' },
        components: [{ type: 'body', parameters: [{ type: 'text', text: pesan }] }],
      },
    };
  }
  return { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { preview_url: false, body: pesan } };
}

// Jawaban Graph API (diteruskan n8n) -> { sent, error, messageId }
export function readSendResult(res) {
  const messageId = res?.messages?.[0]?.id || '';
  if (messageId) return { sent: true, error: '', messageId };
  const err = res?.error || {};
  const code = err.code || '';
  let error = 'WhatsApp menolak pesan' + (code ? ' (kode ' + code + ')' : '') + ': ' + String(err.message || err.error_user_msg || JSON.stringify(res || {})).slice(0, 300);
  if (Number(code) === 131047) error += ' Lewat 24 jam: perlu template WhatsApp (menu Pengaturan).';
  else if (String(code).startsWith('132')) error += ' Cek nama/bahasa template dan jumlah variabelnya (harus satu {{1}}).';
  return { sent: false, error, messageId: '' };
}

export const NO_TEMPLATE_ERROR = 'Sudah lewat 24 jam sejak chat terakhir pelanggan, jadi WhatsApp hanya mengizinkan pesan template. Isi nama template di menu Pengaturan (lihat docs/FOLLOW-UP.md) atau kirim draf ini manual.';

// Satu putaran follow up. deps: { callRpc, getSettings, llm(requestBody) -> json, sendWa(payload) -> json, tz, batch, log }
export async function runFollowups(deps, { leadId = null } = {}) {
  const { callRpc, getSettings, llm, sendWa, tz = 'Asia/Jakarta', batch = 20, log = () => {} } = deps;
  const settings = await getSettings();
  if (!leadId) {
    const gate = shouldRunNow(settings, tz);
    if (!gate.run) return { ran: false, reason: gate.reason, results: [] };
  }
  const leads = await callRpc('followup_due', {
    p_days: Number(settings.after_days), p_max: Number(settings.max), p_lead_id: leadId, p_limit: batch,
  });
  const results = [];
  for (const lead of Array.isArray(leads) ? leads : []) {
    const mode = sendMode(lead, settings);
    let pesan = '';
    let error = '';
    let sent = false;
    try {
      const response = await llm(buildPrompt(lead, mode, { tz }));
      pesan = cleanMessage(response, mode);
      if (!pesan) {
        const llmError = response?.error ? String(response.error.message || response.error.code || '').slice(0, 200) : '';
        error = 'AI gagal menulis pesan follow up' + (llmError ? ': ' + llmError : '') + '. Akan dicoba lagi setelah jeda follow up.';
      }
    } catch (err) {
      error = 'AI tidak dapat dihubungi: ' + err.message;
    }
    if (!error && mode === 'none') error = NO_TEMPLATE_ERROR;
    if (!error) {
      try {
        const result = readSendResult(await sendWa(buildPayload(lead.customer_phone, pesan, mode, settings)));
        sent = result.sent;
        error = result.error;
      } catch (err) {
        error = 'Gagal menghubungi n8n untuk kirim WhatsApp: ' + err.message;
      }
    }
    try {
      await callRpc('mark_followup', { p_lead_id: lead.lead_id, p_text: pesan, p_sent: sent, p_error: error || null });
    } catch (err) {
      log(`mark_followup ${lead.lead_id}: ${err.message}`);
    }
    log(`lead ${lead.lead_id} (${mode}): ${sent ? 'terkirim' : 'tidak terkirim - ' + error}`);
    results.push({ lead_id: lead.lead_id, customer_name: lead.customer_name, mode, sent, error, text: pesan });
  }
  return { ran: true, reason: '', results };
}
