// Node "Siapkan Kirim Jawaban": satu bentuk data untuk jawab tiket dan kirim ulang.
// Jawaban owner bisa diawali baris "[Gambar: <path>]" (lihat Validasi Perintah Owner):
// gambar dikirim dulu dengan teks sebagai caption, atau teks dikirim terpisah bila terlalu
// panjang untuk caption WhatsApp (maks 1024 karakter).
const STORAGE = '/home/node/.n8n/storage/';
const CAPTION_MAX = 1024;
const t = $input.first().json;
const raw = String(t.owner_answer || '');
const m = raw.match(/^\[Gambar: ([^\]\n]+)\]\n?/);
const imagePath = m && !m[1].includes('..') ? m[1].trim() : '';
const text = (m ? raw.slice(m[0].length) : raw).trim();
const captionText = imagePath && text.length <= CAPTION_MAX ? text : '';
return [{ json: {
  ticket_id: t.ticket_id,
  ticket_code: t.ticket_code,
  customer_phone: String(t.customer_phone || '').replace(/\D/g, ''),
  text,
  has_image: Boolean(imagePath),
  image_file: imagePath ? STORAGE + imagePath : '',
  image_name: imagePath ? imagePath.split('/').pop() : '',
  image_mime: /\.png$/i.test(imagePath) ? 'image/png' : 'image/jpeg',
  caption: captionText,
  // Kirim teks sebagai chat sendiri bila tidak ada gambar, atau teks tidak muat di caption.
  send_text: Boolean(text) && !captionText,
} }];
