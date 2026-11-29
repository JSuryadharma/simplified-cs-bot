// Node "Hasil Balasan Owner WA": ubah jawaban endpoint owner/command jadi konfirmasi singkat
// untuk owner di WhatsApp (dikirim dari nomor yang tadi dihubungi owner).
const sent = $('Siapkan Balasan Owner WA').all().filter((i) => i.json.send === true);
return $input.all().map((item, i) => {
  const req = sent[i]?.json || sent[0]?.json || {};
  const r = item.json || {};
  let reply;
  if (r.ok === true) {
    reply = 'Terkirim ke ' + req.customer_name + ' (' + (r.customer_phone || req.customer_phone) + '). Tiket #' + (r.ticket_code || req.ticket_code) + ' selesai.';
    if (req.note) reply += '\n' + req.note;
  } else if (r.error === 'unauthorized') {
    reply = 'Gagal: DASHBOARD_SEND_SECRET belum diisi atau tidak cocok di server n8n.';
  } else {
    reply = 'Gagal kirim jawaban tiket #' + req.ticket_code + ': ' + String(r.message || r.error || 'tidak ada respons dari endpoint owner/command.');
  }
  return { json: { owner_phone: req.owner_phone, reply_phone_number_id: req.reply_phone_number_id, reply } };
});
