// Siapkan Prompt Follow Up: satu item per lead dari rpc followup_due -> request OpenRouter yang
// menulis pesan follow up order dengan bahasa natural (bukan template tetap).
// Sumber kode untuk node Code "Siapkan Prompt Follow Up" di workflows/follow-up-order.json
// (tempel ulang ke node itu kalau file ini diubah; tes: node tests/follow-up-order.test.mjs).
//
// Mode kirim (aturan WhatsApp Cloud API):
// - text     : pelanggan chat dalam 24 jam terakhir -> pesan biasa boleh dikirim.
// - template : lewat 24 jam -> hanya pesan template yang disetujui Meta. Nama template dari
//              menu Pengaturan dashboard (atau env WA_FOLLOWUP_TEMPLATE); isi template punya satu variabel {{1}} = pesan dari AI,
//              mis. "Halo kak, {{1}}" (lihat docs/FOLLOW-UP.md).
// - none     : lewat 24 jam dan template belum diisi -> tidak dikirim; draf pesan disimpan di
//              dashboard supaya owner bisa kirim manual.

const getEnv = (key, fallback = '') => {
  try { const v = $env[key]; return v === undefined || v === null || String(v).trim() === '' ? fallback : String(v).trim(); } catch (e) { return fallback; }
};
// Nama template dari menu Pengaturan dashboard (lewat node "Siapkan Parameter"), atau env
let param = {};
try { param = $('Siapkan Parameter').first().json || {}; } catch (e) { param = {}; }
const template = String(param.template || getEnv('WA_FOLLOWUP_TEMPLATE')).trim();
const templateLang = String(param.template_lang || getEnv('WA_FOLLOWUP_TEMPLATE_LANG', 'id')).trim();
const tz = getEnv('GENERIC_TIMEZONE', 'Asia/Jakarta');
const jam = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: tz }).format(new Date())) % 24;
const waktu = jam < 11 ? 'pagi' : jam < 15 ? 'siang' : jam < 18 ? 'sore' : 'malam';

// Respons PostgREST bisa satu array (satu item) atau sudah dipecah per lead oleh node HTTP
const leads = [];
for (const item of $input.all()) {
  const j = item.json;
  if (Array.isArray(j)) leads.push(...j);
  else if (Array.isArray(j?.result)) leads.push(...j.result);
  else if (j && j.lead_id) leads.push(j);
}

const system = `Anda admin WhatsApp SaViOr (konveksi: kaos, jaket, hoodie, polo, kemeja, seragam, dll). Tugas: menulis SATU pesan follow up untuk pelanggan yang beberapa hari lalu bilang mau order tetapi percakapannya terhenti.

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

return leads.map((lead) => {
  const mode = lead.within_24h ? 'text' : (template ? 'template' : 'none');
  const nama = String(lead.customer_name || '').trim();
  const hariIdle = lead.last_activity_at ? Math.max(1, Math.round((Date.now() - new Date(lead.last_activity_at)) / 86400000)) : null;
  const payload = {
    waktu,
    tanpa_sapaan: mode === 'template',
    nama_pelanggan: /^(pelanggan|customer)?\s*\d*$/i.test(nama) ? '' : nama,
    niat_order: lead.intent_text || '',
    konteks_order: lead.konteks_order || '',
    chat_terakhir_pelanggan: lead.last_customer_text || '',
    balasan_terakhir_admin: lead.last_bot_text || '',
    hari_sejak_chat_terakhir: hariIdle,
    follow_up_ke: Number(lead.followup_count || 0) + 1,
    follow_up_sebelumnya: lead.followup_count ? (lead.last_followup_text || '') : ''
  };
  return { json: {
    lead_id: lead.lead_id,
    customer_phone: String(lead.customer_phone || '').replace(/\D/g, ''),
    customer_name: nama,
    mode,
    template,
    template_lang: templateLang,
    requestBody: {
      temperature: 0.8,
      max_tokens: 1500,
      reasoning: { effort: 'low', exclude: true },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: JSON.stringify(payload) }
      ],
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'pesan_follow_up',
          strict: true,
          schema: { type: 'object', additionalProperties: false, properties: { pesan: { type: 'string' } }, required: ['pesan'] }
        }
      }
    }
  } };
});
