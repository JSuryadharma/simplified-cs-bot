// Siapkan Catat Lead: setiap pesan pelanggan yang sudah diputuskan AI dicatat ke bot.order_leads
// (rpc track_lead) bila pesannya menunjukkan niat order, atau bila pelanggan itu sudah punya lead
// aktif (chat terbaru ikut dicatat). Dipakai untuk tab "Follow up" di dashboard dan workflow cron
// follow-up-order. Cabang samping dari "Parse Keputusan AI"; gagal di sini tidak menghentikan balasan.
// Sumber kode untuk node Code "Siapkan Catat Lead" di workflows/wa-admin-lengkap.json
// (tempel ulang ke node itu kalau file ini diubah; tes: node tests/follow-up-order.test.mjs).
//
// Niat order = salah satu:
// - AI mengisi konteks_order (aturan 28: hanya diisi dalam alur order),
// - pelanggan mengetuk opsi alur order (menjawab_opsi),
// - teks pesan seperti "mau order", "bisa bikin kaos?", "pesan 24 pcs jaket".
// Pertanyaan status pesanan ("pesanan saya kapan jadi?") bukan niat order baru.

const decision = $input.first().json;
const ctx = $('Hasil Customer').first().json;
let menjawabOpsi = null;
try { menjawabOpsi = $('Siapkan Keputusan AI').first().json.menjawabOpsi || null; } catch (e) { menjawabOpsi = null; }

const text = String(ctx.message_text || '').trim();
const PRODUK = 'kaos|baju|t-?shirt|jaket|jacket|hoodie|sweater|crewneck|polo|kemeja|seragam|jersey|topi|tote\\s*bag|tas|apron|celemek|lanyard|id\\s*card|kaos\\s*kaki|varsity|batik|pdh|pdl';
const KATA_KERJA = 'order|pesan|pesen|bikin|buat|produksi|cetak|sablon|bordir|po\\b';
const niatTeks =
  new RegExp('\\b(mau|ingin|pengen|pingin|pengin|mo|rencana|berencana|bisa|boleh|minat|tertarik)\\s+(dong\\s+|kak\\s+|min\\s+)?(' + KATA_KERJA + ')', 'i').test(text) ||
  new RegExp('\\b(' + KATA_KERJA + ')\\s+(\\d+\\s*(pcs|pc|lusin|buah)\\s+)?(' + PRODUK + ')\\b', 'i').test(text) ||
  new RegExp('\\b(terima|nerima|melayani)\\s+(order|pesanan|pembuatan|custom)', 'i').test(text);
const statusPesanan = /\b(pesanan|order(an)?)\s+(saya|aku|ku|kemarin|yang\s+kemarin)\b|\bresi\b|\bsudah\s+(dikirim|jadi)\b/i.test(text);
const konteks = String(decision.konteks_order || '').trim();
const orderIntent = Boolean(konteks) || Boolean(menjawabOpsi) || (niatTeks && !statusPesanan);

return [{ json: {
  p_phone: ctx.customer_phone,
  p_name: ctx.customer_name,
  p_text: text,
  p_order_intent: orderIntent,
  p_bot_reply: decision.action === 'AUTO_REPLY' ? String(decision.reply || '') : '',
  p_konteks: konteks || (menjawabOpsi && menjawabOpsi.konteks) || ''
} }];
