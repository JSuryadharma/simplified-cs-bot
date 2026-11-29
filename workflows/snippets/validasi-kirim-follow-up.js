// Validasi Kirim Follow Up: webhook followup/send dipanggil backend dashboard (dashboard/followup.mjs)
// untuk mengirim satu pesan follow up order lewat WhatsApp. Penjadwalan, AI, dan pencatatan ada di
// dashboard; n8n hanya mengirim karena token WhatsApp ada di credential "WhatsApp account".
// Sumber kode untuk node Code "Validasi Kirim Follow Up" di workflows/follow-up-order.json
// (tes: node tests/follow-up-order.test.mjs).
//
// Body: { payload: <pesan Graph API WhatsApp, type text atau template> }
// Header: x-dashboard-secret = DASHBOARD_SEND_SECRET

const item = $input.first().json || {};
const getEnv = (key) => { try { return String($env[key] || '').trim(); } catch (e) { return ''; } };
const secret = getEnv('DASHBOARD_SEND_SECRET');
const given = String(item.headers?.['x-dashboard-secret'] || '');
const p = item.body?.payload || {};
let error = '';
if (!secret || given !== secret) error = 'secret dashboard tidak cocok';
else if (p.messaging_product !== 'whatsapp' || !/^\d{8,15}$/.test(String(p.to || ''))) error = 'payload tidak valid (nomor tujuan)';
else if (p.type === 'text' ? !String(p.text?.body || '').trim() : p.type === 'template' ? !p.template?.name : true) error = 'payload tidak valid (hanya text atau template)';
// Hanya field yang dikenal yang diteruskan ke Graph API
const payload = error ? null : (p.type === 'text'
  ? { messaging_product: 'whatsapp', recipient_type: 'individual', to: p.to, type: 'text', text: { preview_url: false, body: String(p.text.body).slice(0, 4096) } }
  : { messaging_product: 'whatsapp', recipient_type: 'individual', to: p.to, type: 'template', template: { name: String(p.template.name), language: { code: String(p.template.language?.code || 'id') }, components: Array.isArray(p.template.components) ? p.template.components : [] } });
return [{ json: { ok: !error, error, status: error.startsWith('secret') ? 401 : 400, payload } }];
