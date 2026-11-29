// Siapkan Catat Lead: setiap pesan pelanggan yang sudah diputuskan AI dicatat ke bot.order_leads
// (rpc track_lead) bila percakapannya bisa menggantung: pesan menunjukkan niat order, atau balasan
// bot menanyakan sesuatu ke pelanggan (pertanyaan / pilihan opsi). Pelanggan yang sudah punya lead
// aktif: chat terbaru ikut dicatat. Dipakai untuk tab "Follow up" di dashboard (follow up hanya
// lewat tombol owner). Cabang samping dari "Parse Keputusan AI"; gagal di sini tidak menghentikan balasan.
// Sumber kode untuk node Code "Siapkan Catat Lead" di workflows/wa-admin-lengkap.json
// (tempel ulang ke node itu kalau file ini diubah; tes: node tests/follow-up-order.test.mjs).
//
// Niat order = salah satu:
// - AI mengisi konteks_order (aturan 28: hanya diisi dalam alur order),
// - pelanggan mengetuk opsi alur order (menjawab_opsi),
// - teks pesan seperti "mau order", "bisa bikin kaos?", "pesan 24 pcs jaket".
// Pertanyaan status pesanan ("pesanan saya kapan jadi?") bukan niat order baru.
//
// Menunggu jawaban pelanggan (p_pending) = balasan otomatis (bukan sapaan) yang memberi pilihan opsi
// atau kalimat terakhirnya berupa pertanyaan, mis. "Mau warna apa kak?" (bukan basa-basi penutup).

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
const reply = decision.action === 'AUTO_REPLY' ? String(decision.reply || '').trim() : '';
const kalimatTerakhir = reply.split(/\n+/).map((l) => l.trim()).filter(Boolean).pop() || '';
// Pertanyaan basa-basi penutup ("Ada lagi yang bisa dibantu kak?") tidak dihitung menunggu jawaban
const basaBasi = /\b(ada\s+(lagi|hal\s+lain|yang\s+lain)?\s*yang\s+bisa\s+(saya\s+|kami\s+|aku\s+)?(di)?bantu|ada\s+(pertanyaan|yang\s+mau\s+ditanyakan)\s+lain|bisa\s+(saya\s+|kami\s+)?bantu\s+(lagi|yang\s+lain))/i.test(kalimatTerakhir);
const pending = Boolean(reply) && !decision.is_greeting &&
  ((Array.isArray(decision.options) && decision.options.length >= 2) || (/\?\s*(🙏🏻|🙏)?\s*$/u.test(kalimatTerakhir) && !basaBasi));

return [{ json: {
  p_phone: ctx.customer_phone,
  p_name: ctx.customer_name,
  p_text: text,
  p_order_intent: orderIntent,
  p_bot_reply: reply,
  p_konteks: konteks || (menjawabOpsi && menjawabOpsi.konteks) || '',
  p_pending: pending
} }];
