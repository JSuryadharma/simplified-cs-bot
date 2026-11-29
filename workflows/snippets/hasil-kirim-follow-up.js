// Hasil Kirim Follow Up (mode "Run Once for Each Item"): baca jawaban Graph API WhatsApp.
// Sumber kode untuk node Code "Hasil Kirim Follow Up" di workflows/follow-up-order.json
// (tes: node tests/follow-up-order.test.mjs).

const prev = $('Rapikan Pesan Follow Up').item.json;
const res = $json || {};
const messageId = res.messages?.[0]?.id || '';
const err = res.error || {};
let error = '';
if (!messageId) {
  const code = err.code || err.error_data?.details || '';
  error = 'WhatsApp menolak pesan' + (code ? ' (kode ' + code + ')' : '') + ': ' + String(err.message || err.error_user_msg || JSON.stringify(res)).slice(0, 300);
  // 131047 = lewat 24 jam (re-engagement), 132xxx = masalah template
  if (Number(err.code) === 131047) error += ' Lewat 24 jam: perlu template WA_FOLLOWUP_TEMPLATE.';
  else if (String(err.code || '').startsWith('132')) error += ' Cek nama/bahasa template dan jumlah variabelnya (harus satu {{1}}).';
}
return { json: { ...prev, p_sent: Boolean(messageId), p_error: error, provider_message_id: messageId } };
