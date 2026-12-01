// Follow up percakapan yang menggantung (order yang belum lanjut, pertanyaan admin yang belum
// dijawab pelanggan). Tidak ada kiriman otomatis: dashboard hanya menampilkan percakapan yang
// sudah diam >= N hari, dan pesan baru dikirim setelah owner menekan tombol.
//
// Alur tombol di tab "Follow up":
//   1. "Follow up"  -> draftFollowup: AI (OpenRouter) menulis draf, owner bisa mengubahnya,
//   2. "Kirim"      -> sendFollowup: kirim lewat endpoint n8n "followup/send" (token WhatsApp tetap di
//                      credential n8n "WhatsApp account"), hasil dicatat di rpc mark_followup.
//
// Aturan 24 jam WhatsApp: pesan biasa hanya boleh dalam 24 jam sejak chat terakhir pelanggan.
// Lewat itu wajib template yang disetujui Meta (nama template di menu Pengaturan).
//
// Diuji di tests/follow-up-order.test.mjs.

export function hourIn(tz, date = new Date()) {
  return Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: tz }).format(date)) % 24;
}

// ---------- Pengaturan follow up (menu Pengaturan) ----------
export const SETTING_LIMITS = {
  after_days: { min: 1, max: 60, label: 'Tampilkan setelah (hari)' },
};
const FALLBACK = { after_days: 3, template: '', template_lang: 'id' };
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
  const days = toInt(env.FOLLOWUP_AFTER_DAYS);
  if (inRange('after_days', days)) d.after_days = days;
  const template = String(env.WA_FOLLOWUP_TEMPLATE || '').trim();
  if (validTemplate(template)) d.template = template;
  const lang = String(env.WA_FOLLOWUP_TEMPLATE_LANG || '').trim();
  if (validLang(lang)) d.template_lang = lang;
  return d;
}

// Nilai yang berlaku = default .env ditimpa nilai tersimpan yang valid (nilai lama yang tidak
// valid, mis. 2.01, diabaikan). Kunci lama (enabled, max, jam kirim) tidak dipakai lagi.
export function effectiveSettings(defaults, saved = {}) {
  const e = { ...defaults };
  const s = saved && typeof saved === 'object' ? saved : {};
  const days = toInt(s.after_days);
  if (inRange('after_days', days)) e.after_days = days;
  if (typeof s.template === 'string' && (s.template.trim() === '' || validTemplate(s.template.trim()))) e.template = s.template.trim() || defaults.template;
  if (typeof s.template_lang === 'string' && validLang(s.template_lang.trim())) e.template_lang = s.template_lang.trim();
  return e;
}

// Validasi isian menu Pengaturan -> { value } atau { error }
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

const SYSTEM = (waktu) => `Anda admin WhatsApp SaViOr (konveksi: kaos, jaket, hoodie, polo, kemeja, seragam, dll). Tugas: menulis SATU pesan follow up untuk pelanggan yang percakapannya menggantung beberapa hari, misalnya order yang belum dilanjutkan atau pertanyaan admin yang belum dijawab pelanggan.

ATURAN:
1. Bahasa Indonesia santai dan hangat seperti admin manusia, singkat (1-3 kalimat, maks 300 karakter). Panggil pelanggan "kak". Jangan menebak jenis kelamin atau usia dari nama.
2. Lihat balasan_terakhir_admin dan chat_terakhir_pelanggan: sebut hal yang masih menggantung secara spesifik (mis. pertanyaan yang belum dijawab, atau produk yang mau diorder) supaya tidak terasa template. Jangan mengarang detail yang tidak ada di data.
3. Akhiri dengan SATU pertanyaan ringan yang memudahkan pelanggan melanjutkan (mis. mengulang pertanyaan admin dengan lebih singkat, atau menanyakan apakah masih jadi).
4. Jangan menyebut harga, diskon, promo, stok, atau tenggat yang tidak ada di data. Jangan menekan atau terkesan memaksa. Jangan menyebut AI, sistem, atau otomatis.
5. Tanpa emoji. Paling banyak satu 🙏🏻 di akhir, dan hanya kadang-kadang. Jangan pernah memakai 🤗.
6. Satu paragraf tanpa baris baru, tanpa tanda kutip pembuka/penutup, tanpa placeholder seperti [nama].
7. Bila follow_up_ke lebih dari 1, jangan mengulang kalimat follow_up_sebelumnya; buat lebih singkat dan beri ruang (mis. "kalau belum sekarang juga tidak apa-apa").
8. Bila tanpa_sapaan = true, pesan akan ditempel setelah "Halo kak," di template WhatsApp: JANGAN membuka dengan sapaan (halo/hai/pagi/siang kak), langsung ke isi. Bila tanpa_sapaan = false, buka dengan sapaan sesuai waktu (mis. "${waktu} kak").
9. Output wajib JSON sesuai schema: {"pesan": "..."}.`;

// Request OpenRouter untuk satu percakapan (tanpa model; ditambahkan pemanggil)
export function buildPrompt(lead, mode, { tz = 'Asia/Jakarta', now = new Date() } = {}) {
  const jam = hourIn(tz, now);
  const waktu = jam < 11 ? 'pagi' : jam < 15 ? 'siang' : jam < 18 ? 'sore' : 'malam';
  const nama = String(lead.customer_name || '').trim();
  const payload = {
    waktu,
    tanpa_sapaan: mode === 'template',
    nama_pelanggan: /^(pelanggan|customer)?\s*\d*$/i.test(nama) ? '' : nama,
    yang_menggantung: lead.reason === 'pertanyaan' ? 'pertanyaan admin belum dijawab pelanggan' : 'order belum dilanjutkan',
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

// Rapikan teks follow up (dari AI atau hasil edit owner). Mengembalikan '' bila kosong.
export function tidyMessage(text, mode) {
  let pesan = String(text || '');
  const adaDoa = /🙏/u.test(pesan);
  pesan = pesan
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}]/gu, '')
    .replace(/\[[^\]]*\]|\{\{[^}]*\}\}/g, '')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\b(kamu|anda)\b/gi, 'kakak')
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

// Ambil + rapikan pesan dari jawaban OpenRouter. Mengembalikan '' bila tidak bisa dipakai.
export function cleanMessage(response, mode) {
  const choice = response?.choices?.[0];
  if (!choice || choice.finish_reason === 'length') return '';
  let content = choice.message?.content || '';
  if (typeof content !== 'string') content = JSON.stringify(content);
  content = content.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  let pesan = '';
  try { pesan = String(JSON.parse(content).pesan || ''); } catch { pesan = /^\s*[{[]/.test(content) ? '' : content; }
  return tidyMessage(pesan, mode);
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

export const NO_TEMPLATE_ERROR = 'Sudah lewat 24 jam sejak chat terakhir pelanggan, jadi WhatsApp hanya mengizinkan pesan template. Isi nama template di menu Pengaturan, atau salin pesan ini dan kirim manual.';

async function activeLead(callRpc, leadId) {
  const leads = await callRpc('followup_due', { p_days: 0, p_max: 0, p_lead_id: leadId, p_limit: 1 });
  return Array.isArray(leads) && leads[0] ? leads[0] : null;
}

// Tombol "Follow up": AI menulis draf, belum dikirim. deps: { callRpc, getSettings, llm, tz }
export async function draftFollowup(deps, leadId) {
  const { callRpc, getSettings, llm, tz = 'Asia/Jakarta' } = deps;
  const [settings, lead] = await Promise.all([getSettings(), activeLead(callRpc, leadId)]);
  if (!lead) return { ok: false, status: 409, error: 'Percakapan ini sudah tidak aktif.' };
  const mode = sendMode(lead, settings);
  let text = '';
  let error = '';
  try {
    const response = await llm(buildPrompt(lead, mode, { tz }));
    text = cleanMessage(response, mode);
    if (!text) {
      const llmError = response?.error ? String(response.error.message || response.error.code || '').slice(0, 200) : '';
      error = 'AI gagal menulis pesan' + (llmError ? ': ' + llmError : '') + '. Coba lagi atau tulis sendiri.';
    }
  } catch (err) {
    error = 'AI tidak dapat dihubungi: ' + err.message;
  }
  return { ok: true, lead_id: lead.lead_id, customer_name: lead.customer_name, mode, text, error, warning: mode === 'none' ? NO_TEMPLATE_ERROR : '' };
}

// Tombol "Kirim": kirim teks (draf AI yang mungkin sudah diedit owner). deps: { callRpc, getSettings, sendWa, log }
export async function sendFollowup(deps, leadId, rawText) {
  const { callRpc, getSettings, sendWa, log = () => {} } = deps;
  const [settings, lead] = await Promise.all([getSettings(), activeLead(callRpc, leadId)]);
  if (!lead) return { ok: false, status: 409, error: 'Percakapan ini sudah tidak aktif.' };
  const mode = sendMode(lead, settings);
  const text = tidyMessage(rawText, mode);
  if (!text) return { ok: false, status: 400, error: 'Pesan kosong.' };
  if (mode === 'none') return { ok: false, status: 400, error: NO_TEMPLATE_ERROR };
  let sent = false;
  let error = '';
  try {
    const result = readSendResult(await sendWa(buildPayload(lead.customer_phone, text, mode, settings)));
    sent = result.sent;
    error = result.error;
  } catch (err) {
    error = 'Gagal menghubungi n8n untuk kirim WhatsApp: ' + err.message;
  }
  try {
    await callRpc('mark_followup', { p_lead_id: lead.lead_id, p_text: text, p_sent: sent, p_error: error || null });
  } catch (err) {
    log(`mark_followup ${lead.lead_id}: ${err.message}`);
  }
  log(`lead ${lead.lead_id} (${mode}): ${sent ? 'terkirim' : 'tidak terkirim - ' + error}`);
  return { ok: true, lead_id: lead.lead_id, customer_name: lead.customer_name, mode, sent, error, text };
}
