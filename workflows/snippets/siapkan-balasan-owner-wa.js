// Node "Siapkan Balasan Owner WA": owner membalas tiket langsung dari WhatsApp.
// Format pesan owner ke nomor bot (kode tiket dan nomor/chat id pelanggan terlihat di dashboard):
//   #TKT-XXXXXXXX jawaban        -> balas tiket itu
//   628xxxxxxxxxx jawaban        -> balas tiket terbuka terbaru milik nomor/chat id itu
//   /bantuan                     -> daftar format
// Jawaban diteruskan ke endpoint owner/command (alur yang sama dengan tombol Kirim di dashboard),
// jadi kirim ke pelanggan, tiket selesai, dan simpan knowledge tetap satu jalur.
const OPEN = ['waiting_owner', 'owner_replied'];
const raw = $input.first()?.json;
const tickets = Array.isArray(raw) ? raw : (Array.isArray(raw?.result) ? raw.result : []);
const digits = (s) => {
  const d = String(s || '').replace(/\D/g, '');
  return d.startsWith('0') ? '62' + d.slice(1) : d;
};
const HELP = 'Balas tiket dari WhatsApp:\n'
  + '#TKT-XXXXXXXX jawaban\n'
  + '628xxxxxxxxxx jawaban (nomor/chat id pelanggan, dipakai tiket terbuka terbarunya)\n'
  + 'Kode tiket dan nomor pelanggan ada di dashboard tiket.';

return $('Perintah Owner via WA?').all().map((item) => {
  const msg = item.json;
  const text = String(msg.text || '').trim();
  const base = {
    owner_phone: msg.phone,
    reply_phone_number_id: String(msg.reply_phone_number_id || $env.WA_BUSINESS_PHONE_NUMBER_ID || '1206698449192012'),
  };
  const info = (reply) => ({ json: { ...base, send: false, reply } });

  let ticket = null;
  let answer = '';
  let note = '';
  const byCode = text.match(/^#?(TKT-[A-Za-z0-9]{8})(?![A-Za-z0-9])[\s:,-]*([\s\S]*)$/i);
  const byPhone = byCode ? null : text.match(/^\+?(\d{8,15})(?:@[\w.]+)?(?:[\s:,-]+([\s\S]*))?$/);
  if (byCode) {
    const code = byCode[1].toUpperCase();
    answer = byCode[2].trim();
    if (!answer) return info('Jawaban kosong. Format: #' + code + ' jawaban');
    ticket = tickets.find((t) => String(t.code || '').toUpperCase() === code);
    if (!ticket) return info('Tiket #' + code + ' tidak ditemukan. Cek kode tiket di dashboard.');
    if (!OPEN.includes(ticket.status)) return info('Tiket #' + code + ' sudah selesai, jawaban tidak dikirim.');
  } else if (byPhone) {
    const phone = digits(byPhone[1]);
    answer = String(byPhone[2] || '').trim();
    if (!answer) return info('Jawaban kosong. Format: ' + phone + ' jawaban');
    // dashboard_tickets sudah urut terbaru dulu
    const open = tickets.filter((t) => digits(t.customer_phone) === phone && OPEN.includes(t.status));
    if (!open.length) return info('Tidak ada tiket terbuka untuk ' + phone + '. Cek nomor/chat id di dashboard.');
    ticket = open[0];
    if (open.length > 1) note = 'Ada ' + open.length + ' tiket terbuka untuk nomor ini; dipakai yang terbaru (#' + ticket.code + ').';
  } else {
    return info(HELP);
  }
  return { json: {
    ...base,
    send: true,
    ticket_code: String(ticket.code).toUpperCase(),
    customer_phone: digits(ticket.customer_phone),
    customer_name: ticket.customer_name || 'Pelanggan',
    text: answer,
    note,
  } };
});
