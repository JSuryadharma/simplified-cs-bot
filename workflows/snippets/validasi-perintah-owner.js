// Node "Validasi Perintah Owner" (endpoint owner/command dari dashboard tiket).
// Hanya dashboard tiket yang memegang DASHBOARD_SEND_SECRET yang boleh memanggil endpoint ini.
const { timingSafeEqual } = require('crypto');
const secret = String($env.DASHBOARD_SEND_SECRET || '');
const given = String(($json.headers || {})['x-dashboard-secret'] || '');
const authorized = secret !== '' && given.length === secret.length && timingSafeEqual(Buffer.from(given), Buffer.from(secret));
if (!authorized) return [{ json: { ok: false, status: 401, error: 'unauthorized', message: 'Secret dashboard tidak valid.' } }];

const body = $json.body || {};
const action = String(body.action || '').trim().toLowerCase();
const fail = (message) => [{ json: { ok: false, status: 400, error: 'invalid_payload', message } }];

if (action === 'reply') {
  const ticketCode = String(body.ticket_code || '').trim().replace(/^#/, '').toUpperCase();
  const text = String(body.text || '').trim();
  // Gambar opsional: path relatif di storage n8n (aset knowledge atau upload owner-replies/).
  // Hanya JPG/PNG karena WhatsApp tidak menerima format lain untuk pesan gambar.
  const imagePath = String(body.image_path || '').trim();
  if (!/^TKT-[A-Z0-9]{8}$/.test(ticketCode)) return fail('ticket_code harus berformat TKT-XXXXXXXX.');
  if (imagePath && !/^(owner-replies\/)?[\w.()+-][\w .()+-]{0,179}\.(jpe?g|png)$/i.test(imagePath)) return fail('image_path harus file JPG/PNG di storage.');
  if (!text && !imagePath) return fail('Jawaban owner kosong.');
  // Gambar dicatat di baris pertama jawaban owner supaya ikut tersimpan di tiket (kirim ulang
  // dan tampilan dashboard bisa membacanya tanpa kolom baru).
  const answer = (imagePath ? '[Gambar: ' + imagePath + ']' + (text ? '\n' : '') : '') + text;
  return [{ json: { ok: true, action, ticket_code: ticketCode, owner_text: '#' + ticketCode + ' ' + answer } }];
}
if (action === 'resend') {
  const ticketId = String(body.ticket_id || '').trim();
  if (!/^[0-9a-f-]{36}$/i.test(ticketId)) return fail('ticket_id tidak valid.');
  return [{ json: { ok: true, action, ticket_id: ticketId } }];
}
if (action === 'orders') {
  const filter = String(body.filter || 'hari_ini').trim();
  if (!/^(hari_ini|semua|\+?\d{8,15})$/i.test(filter)) return fail('filter harus hari_ini, semua, atau nomor 628xxx.');
  return [{ json: { ok: true, action, owner_text: '/pesanan ' + filter } }];
}
return fail('action harus reply, resend, atau orders.');
