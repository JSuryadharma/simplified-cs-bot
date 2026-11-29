// Rapikan Pesan Follow Up (mode "Run Once for Each Item"): ambil pesan dari jawaban OpenRouter,
// bersihkan (emoji, baris baru, panjang), lalu siapkan payload WhatsApp (text atau template).
// Sumber kode untuk node Code "Rapikan Pesan Follow Up" di workflows/follow-up-order.json
// (tempel ulang ke node itu kalau file ini diubah; tes: node tests/follow-up-order.test.mjs).
//
// Output dipakai "Siap Kirim?" (send), "Kirim Follow Up WA" (whatsapp_payload) dan
// "DB Catat Follow Up" (p_lead_id, p_text, p_sent, p_error).

const prep = $('Siapkan Prompt Follow Up').item.json;
const res = $json || {};
const getEnv = (key, fallback = '') => {
  try { const v = $env[key]; return v === undefined || v === null || String(v).trim() === '' ? fallback : String(v).trim(); } catch (e) { return fallback; }
};

let content = res.choices?.[0]?.message?.content || '';
if (typeof content !== 'string') content = JSON.stringify(content);
content = content.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
let pesan = '';
try { pesan = String(JSON.parse(content).pesan || ''); } catch (e) { pesan = /^\s*[{[]/.test(content) ? '' : content; }
if (res.choices?.[0]?.finish_reason === 'length') pesan = '';

// Satu 🙏🏻 di akhir boleh; emoji lain (termasuk 🤗) dibuang
const adaDoa = /🙏/u.test(pesan);
pesan = pesan
  .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}]/gu, '')
  .replace(/\[[^\]]*\]|\{\{[^}]*\}\}/g, '')
  .replace(/^["'“”]+|["'“”]+$/g, '')
  .replace(/\s+/g, ' ')
  .trim();
if (prep.mode === 'template') pesan = pesan.replace(/^(hal+o|hai|hi|pagi|siang|sore|malam|selamat\s+\w+)\s+(kak|ka)\b[\s,.!]*/i, '').trim();
const MAX = 600;
if (pesan.length > MAX) {
  const potong = pesan.slice(0, MAX);
  const akhir = Math.max(potong.lastIndexOf('. '), potong.lastIndexOf('? '), potong.lastIndexOf('! '));
  pesan = (akhir > MAX * 0.5 ? potong.slice(0, akhir + 1) : potong).trim();
}
if (pesan && adaDoa) pesan = pesan.replace(/[.!]?$/, '') + ' 🙏🏻';
if (pesan) pesan = pesan.charAt(0).toUpperCase() + pesan.slice(1);

const llmError = res.error ? String(res.error.message || res.error.code || JSON.stringify(res.error)).slice(0, 200) : '';
let error = '';
if (!pesan) error = 'AI gagal menulis pesan follow up' + (llmError ? ': ' + llmError : '') + '. Akan dicoba lagi di jadwal berikutnya setelah jeda follow up.';
else if (prep.mode === 'none') error = 'Sudah lewat 24 jam sejak chat terakhir pelanggan, jadi WhatsApp hanya mengizinkan pesan template. Isi nama template di menu Pengaturan dashboard (lihat docs/FOLLOW-UP.md) atau kirim draf ini manual.';
else if (!prep.customer_phone) error = 'Nomor pelanggan kosong';

const lang = String(prep.template_lang || getEnv('WA_FOLLOWUP_TEMPLATE_LANG', 'id'));
const whatsapp_payload = prep.mode === 'template'
  ? { messaging_product: 'whatsapp', recipient_type: 'individual', to: prep.customer_phone, type: 'template',
      template: { name: prep.template, language: { code: lang }, components: [{ type: 'body', parameters: [{ type: 'text', text: pesan }] }] } }
  : { messaging_product: 'whatsapp', recipient_type: 'individual', to: prep.customer_phone, type: 'text', text: { preview_url: false, body: pesan } };

return { json: {
  lead_id: prep.lead_id,
  customer_phone: prep.customer_phone,
  mode: prep.mode,
  send: !error,
  whatsapp_payload,
  p_lead_id: prep.lead_id,
  p_text: pesan,
  p_sent: false,
  p_error: error
} };
