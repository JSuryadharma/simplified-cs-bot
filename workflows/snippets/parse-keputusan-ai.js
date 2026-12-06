// Parse Keputusan AI: baca JSON keputusan LLM lalu terapkan pengaman (guardrail) sebelum dikirim:
// AUTO_REPLY tanpa knowledge hanya untuk jenis tertentu, nominal rupiah harus dari knowledge/order,
// aset gambar harus cocok, opsi dibersihkan, emoji 🤗 dibuang, komplain/janji cek membuka tiket,
// eskalasi selalu dibalas dengan balasan penahan (chat tidak menggantung).
// Sumber kode untuk node Code "Parse Keputusan AI" di workflows/wa-admin-lengkap.json
// (tempel ulang dengan: node scripts/sync-snippets.mjs; uji: tests/scenarios).
const ctx = $('Hasil Customer').first().json;
const prep = $('Siapkan Keputusan AI').first().json;
let content = $json.choices?.[0]?.message?.content || '';
if (typeof content !== 'string') content = JSON.stringify(content);
content = content.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
let parsed;
try { parsed = JSON.parse(content); } catch { parsed = {}; }
if ($json.choices?.[0]?.finish_reason === 'length') parsed = {};
const llmFailed = !content;
const finishReason = $json.choices?.[0]?.finish_reason || '';
const llmModel = $json.model || '';
const llmError = $json.error ? String($json.error.message || $json.error.code || JSON.stringify($json.error)).slice(0, 160) : '';
const llmFailReason = llmError ? 'OpenRouter error: ' + llmError
  : finishReason === 'length' ? 'jawaban model terpotong (token habis untuk reasoning)'
  : !content ? 'model tidak mengembalikan jawaban'
  : (!Object.keys(parsed).length ? 'jawaban model bukan JSON yang valid' : '');

const hasKnowledge = Array.isArray(prep.knowledge) && prep.knowledge.length > 0;
// Projek produksi pelanggan ini dari aplikasi SaViOr (SPK + progress, receive_customer -> projek_savior)
const projekSavior = Array.isArray(ctx.projek_savior) ? ctx.projek_savior : [];
const hasOrders = (Array.isArray(ctx.orders) && ctx.orders.length > 0) || projekSavior.length > 0;
let action = parsed.action === 'AUTO_REPLY' ? 'AUTO_REPLY' : 'ESCALATE';
// Buang placeholder gambar/asset yang kadang ditulis model, mis. "[Lampirkan gambar ...]"
let reply = String(parsed.reply || '')
  .replace(/\[[^\]]*(gambar|foto|image|asset|lampir)[^\]]*\]/gi, '')
  .replace(/[ \t]+\n/g, '\n').replace(/\s{2,}/g, ' ').trim();
// Tanggapan atas tiket yang masih menunggu owner: balas singkat, jangan eskalasi ulang.
// Balasan tidak boleh memuat angka (harga/tanggal/jumlah) karena jawabannya belum ada dari owner.
// Pesan pendek yang hanya menagih tiket terbuka ("jadi berapa kak?", "gimana kak?", "ditunggu ya") juga dianggap
// tagihan walau model memilih ESCALATE, supaya tidak menambah pertanyaan dobel ke tiket owner
const tagihPendek = String(ctx.message_text || '').trim().split(/\s+/).length <= 6 &&
  /^(jadi|terus|trus|lalu|gimana|gmn|bagaimana|berapa|brp|udah|sudah|sdh|kapan|ditunggu|oke|ok|masih|belum|blm|halo|kak)\b/i.test(String(ctx.message_text || '').trim()) &&
  !/\b(kaos|jaket|hoodie|polo|kemeja|topi|tote|lanyard|jersey|seragam|apron|alamat|minimal|bahan|ukuran|size)\b/i.test(String(ctx.message_text || ''));
if (Boolean(ctx.open_ticket_code) && action === 'ESCALATE' && tagihPendek) { action = 'AUTO_REPLY'; parsed.followup_tiket_terbuka = true; reply = ''; }
const ticketFollowup = Boolean(ctx.open_ticket_code) && parsed.followup_tiket_terbuka === true && action === 'AUTO_REPLY';
if (ticketFollowup && (!reply || /\d/.test(reply))) {
  reply = 'Baik kak, pertanyaan sebelumnya masih kami cek dengan owner ya. Nanti segera kami kabari.';
}
// Sapaan murni saja (bukan "halo, mau order jaket bisa?") yang balasannya boleh diganti template sapaan
const sapaanMurni = /^[\s,.!?🙏👋🏻]*((hal+o|hai|hi|hei|hallo|permisi|punten|tes|test|ping|p|pagi|siang|sore|malam|selamat\s+(pagi|siang|sore|malam)|assalamu'?alaikum\S*|salam|makasih|terima\s*kasih|thanks|thx|ok(e|ay)?|siap|sip|ya+|yah|banyak|deh|dong|nih)[\s,.!?🙏👋🏻]*(kak|ka|min|admin|bu|pak|gan|sis|mas|mbak)?[\s,.!?🙏👋🏻]*)+$/i.test(String(ctx.message_text || ''));
let jenis = String(parsed.jenis || '');
const pesanPendek = String(ctx.message_text || '').trim().split(/\s+/).length <= 4 && !/\?|harga|berapa|kapan|bisa|order|pesan|bikin/i.test(String(ctx.message_text || ''));
const isGreeting = action === 'AUTO_REPLY' && (parsed.sapaan === true || jenis === 'sapaan') && (sapaanMurni || pesanPendek);
if (isGreeting && (!reply || /\d|owner|tiket|dicek/i.test(reply))) reply = 'Halo kak, ada yang bisa kami bantu?';
// AUTO_REPLY tanpa knowledge/data order hanya untuk balasan yang tidak memberi informasi baru:
// melanjutkan alur order (bertanya satu hal), menolak topik di luar konveksi, atau komplain (minta maaf + tiket).
// Balasan seperti ini tidak boleh memuat angka selain yang ditulis pelanggan.
const menjawabOpsi = prep.menjawabOpsi || null;
const angkaPelanggan = new Set(String(ctx.message_text || '').match(/\d+/g) || []);
const angkaBaru = (String(reply).match(/\d+/g) || []).filter((n) => !angkaPelanggan.has(n));
const bolehTanpaKnowledge = !angkaBaru.length && (menjawabOpsi || ['alur_order', 'di_luar_topik', 'komplain'].includes(jenis));
if (action === 'AUTO_REPLY' && !ticketFollowup && !isGreeting && (!reply || (!hasKnowledge && !hasOrders && !bolehTanpaKnowledge))) action = 'ESCALATE';
// Menanyakan pesanan sendiri tanpa data order: owner yang menjawab (bukan gambaran umum lama produksi)
const tanyaPesananSendiri = /\b(pesanan|order(an)?|barang)(nya)?\s+(saya|aku|ku|kami)\b|\bresi(nya)?\b|\bsudah\s+(dikirim|jadi|sampai)\b|\bkapan\s+(jadi|dikirim|sampai|selesai)\b/i.test(String(ctx.message_text || ''));
if (action === 'AUTO_REPLY' && !ticketFollowup && tanyaPesananSendiri && !hasOrders && jenis !== 'komplain') action = 'ESCALATE';
// Pesan media (gambar/dokumen/stiker) tidak bisa dibaca model: owner selalu diberi tiket
const pesanMedia = /^\[Pelanggan mengirim pesan tipe /.test(String(ctx.message_text || ''));

// Gambar hanya dikirim bila pelanggan meminta contoh/gambar/size chart pada pesan terakhirnya
const assetRequest = prep.assetRequest || {};
const recentCustomerText = (ctx.recent_messages || []).filter((m) => m.sender === 'customer').slice(-2).map((m) => m.text).join(' ') || ctx.message_text;
const askedForImage = Boolean(assetRequest.kind) || Boolean(menjawabOpsi) ||
  /gambar|foto|contoh|katalog|referensi|lihat|desain|model|pic|photo|size\s*-?\s*chart|tabel\s+ukuran|price\s*-?\s*list|daftar\s+harga|mockup/i.test(recentCustomerText);
const isImageEntry = (entry) => entry.content_type === 'image_asset' && entry.asset_id && entry.asset_path && String(entry.mime_type).startsWith('image/');
const requestedAssetId = String(parsed.asset_id || '').trim();
let selectedAsset = askedForImage ? (prep.knowledge.find((entry) => isImageEntry(entry) && entry.asset_id === requestedAssetId) || null) : null;
// Aset pilihan model yang jenisnya beda dengan permintaan (mis. mockup jaket untuk "size chart jaket") dibuang
const matched = assetRequest.match || null;
let wrongKind = false;
if (selectedAsset && matched && selectedAsset.asset_id !== matched.asset_id && selectedAsset.asset_kind !== matched.asset_kind) { selectedAsset = null; wrongKind = true; }
// Untuk permintaan contoh produk, aset pilihan model harus produk yang sama (mis. bukan seragam untuk "contoh topi")
if (selectedAsset && matched && assetRequest.kind === 'foto' && !(assetRequest.kandidat || []).includes(selectedAsset.asset_id)) { selectedAsset = null; wrongKind = true; }
// Gambar referensi (detail/ukuran/model) bukan jawaban untuk "minta contoh" bila ada contoh produk/desain yang cocok
if (selectedAsset && matched && assetRequest.kind === 'foto' && String(selectedAsset.asset_detail).startsWith('referensi') && String(matched.asset_detail).startsWith('contoh')) { selectedAsset = null; wrongKind = true; }
// Pesan yang juga menanyakan hal yang butuh owner (harga, stok, jadwal, pesanan) tidak dijawab otomatis oleh sistem
const asksOther = /harga|biaya|ongkir|diskon|\bstok\b|kapan|deadline|tanggal|resi|pesanan saya|order saya|nego/i.test(ctx.message_text);
let assetOverride = false;
if (!selectedAsset && matched && (action === 'AUTO_REPLY' || !asksOther)) {
  // Ada aset yang cocok tetapi model eskalasi/gagal/lupa asset_id/memilih aset yang salah: kirim aset itu
  selectedAsset = matched;
  if (action !== 'AUTO_REPLY' || !reply || isGreeting || wrongKind || requestedAssetId) {
    const produk = String(matched.produk || '').split('/')[0].trim();
    const label = matched.asset_kind === 'size_chart' ? 'size chart ' + produk + ' kami'
      : matched.asset_kind === 'price_list' ? 'price list ' + produk + ' kami'
      : matched.asset_kind === 'katalog' ? 'katalog warna ' + produk + ' kami' : 'contoh ' + produk + ' kami';
    reply = 'Baik kak, berikut ' + label.replace(/\s+/g, ' ').trim() + ' ya';
    assetOverride = true;
  }
  action = 'AUTO_REPLY';
} else if (!selectedAsset && !matched && !asksOther && !(assetRequest.produk || []).length && (assetRequest.kandidat_produk || []).length > 1 && !(action === 'AUTO_REPLY' && Array.isArray(parsed.opsi) && parsed.opsi.length > 1)) {
  // Minta size chart/katalog tanpa menyebut produk: tanyakan produknya, jangan eskalasi
  const daftar = assetRequest.kandidat_produk;
  reply = 'Boleh tahu untuk produk apa kak? Kami punya ' + (assetRequest.kind === 'size_chart' ? 'size chart ' : assetRequest.kind === 'katalog' ? 'katalog ' : assetRequest.kind === 'price_list' ? 'price list ' : '') +
    daftar.slice(0, -1).join(', ') + ' dan ' + daftar[daftar.length - 1] + '.';
  action = 'AUTO_REPLY';
  assetOverride = true;
  parsed.opsi = daftar.map((p) => p.charAt(0).toUpperCase() + p.slice(1));
}

// PENJAGA_NOMINAL: nominal rupiah di balasan otomatis harus berasal dari knowledge yang boleh dijawab atau data order
const toRupiah = (raw) => {
  const s = String(raw).toLowerCase().replace(/\s+/g, '');
  const unit = /jt|juta/.test(s) ? 1e6 : /rb|ribu|k$/.test(s) ? 1e3 : 1;
  const num = s.replace(/[^\d.,]/g, '');
  // "1.150rb" = 1.150.000 (titik ribuan), "11.5rb" / "11,5rb" = 11.500, "1.485jt" = 1.485.000
  const value = unit > 1 ? (unit === 1e3 && /^\d{1,3}([.,]\d{3})+$/.test(num) ? Number(num.replace(/[.,]/g, '')) : Number(num.replace(',', '.'))) : Number(num.replace(/[.,]/g, ''));
  return Math.round(value * unit);
};
const nominalDari = (s) => (String(s || '').match(/\d+(?:[.,]\d+)*\s*(?:rb|ribu|jt|juta|k)\b|\d{1,3}(?:[.,]\d{3})+/gi) || []).map(toRupiah).filter((v) => v >= 1000);
const nominalBoleh = new Set([
  ...prep.knowledge.filter((e) => e.auto_reply !== false && e.content_type !== 'price_reference').flatMap((e) => nominalDari(e.answer + ' ' + e.text)),
  ...nominalDari(JSON.stringify(ctx.orders || [])),
  ...nominalDari(ctx.message_text),
]);
// Total = harga satuan yang diizinkan x jumlah pcs/lusin yang disebut pelanggan juga boleh
const jumlah = (String(ctx.message_text).match(/(\d+)\s*(pcs|pc|buah|biji|lusin)/gi) || [])
  .map((m) => { const n = parseInt(m, 10); return /lusin/i.test(m) ? n * 12 : n; });
for (const harga of [...nominalBoleh]) for (const q of jumlah) nominalBoleh.add(harga * q);
// Salah tulis umum model: "11.500rb" maksudnya 11.500. Bila bacaan "rb" tidak diizinkan tetapi angkanya
// sendiri ada di knowledge, buang "rb"-nya
reply = reply.replace(/(\d{1,3}(?:[.,]\d{3})+)\s*(rb|ribu)\b/gi, (m, angka) => {
  const tanpaRb = Number(angka.replace(/[.,]/g, ''));
  return !nominalBoleh.has(toRupiah(m)) && nominalBoleh.has(tanpaRb) ? angka : m;
});
const nominalAsing = action === 'AUTO_REPLY' ? nominalDari(reply).filter((v) => !nominalBoleh.has(v)) : [];
if (nominalAsing.length) {
  action = 'ESCALATE';
  parsed.needs_summary = 'Pelanggan menanyakan: ' + ctx.message_text;
  parsed.owner_question = 'Mohon konfirmasi harga/nominal untuk pertanyaan pelanggan ini (balasan otomatis ditahan karena nominalnya tidak ada di knowledge).';
}
// Saat eskalasi pertanyaan harga, sertakan referensi harga sebelumnya untuk owner
if (action !== 'AUTO_REPLY' && /harga|biaya|berapa|price|ongkir/i.test(ctx.message_text)) {
  // Hanya referensi yang topiknya sama dengan pertanyaan (kata >= 4 huruf yang sama)
  const kata = new Set(String(ctx.message_text).toLowerCase().match(/[a-z]{4,}/g) || []);
  const refs = prep.knowledge.filter((e) => e.content_type === 'price_reference')
    .filter((e) => (String(e.question + ' ' + e.answer).toLowerCase().match(/[a-z]{4,}/g) || []).some((w) => kata.has(w) && !['harga', 'berapa', 'untuk', 'kalau', 'pesan'].includes(w)))
    .slice(0, 2).map((e) => '- ' + e.answer);
  if (refs.length) parsed.owner_question = String(parsed.owner_question || 'Mohon berikan harga untuk pertanyaan pelanggan ini.').trim() + '\nReferensi harga sebelumnya:\n' + refs.join('\n');
}

// Balasan otomatis yang berjanji mengecek/mengabari (atau komplain) juga membuka tiket supaya owner tahu
const janjiCek = /\b(saya|kami|aku)\s+(cek(kan)?|tanyakan|konfirmasi(kan)?|hitung(kan)?)\b|\b(cek|tanyakan|hitungkan|konfirmasi)\s+dulu\b|\b(segera|nanti)\s+(kami\s+|saya\s+)?(kabari|dikabari|info(kan)?)\b|\bdicek\s+dulu\b/i;
// Janji bersyarat / ajakan ("kalau di bawah itu, nanti kami cek", "silakan tanyakan dulu, nanti kami cek") tidak dihitung
const kalimatJanji = (reply.match(/[^.!?\n]+[.!?]*/g) || []).filter((k) => !/\b(kalau|kalo|jika|bila|apabila|seandainya|silakan|boleh)\b/i.test(k));
// Pertanyaan harga yang dijawab dengan pertanyaan alur order (tanpa harga dari price list): owner tetap diberi tiket
const hargaDitunda = jenis === 'alur_order' && /harga|biaya|berapa(an)?\s*(per\s*)?(pcs|potong|biji)|\bprice\b/i.test(String(ctx.message_text || '')) && !nominalDari(reply).length;
// Projek lewat deadline yang ditanyakan/dikeluhkan pelanggan: owner selalu diberi tiket untuk menindaklanjuti
const projekTelat = projekSavior.filter((p) => p && p.telat === true);
const tanyaProgres = tanyaPesananSendiri || /sampai\s+mana|progres|progress|udah\s+jadi|sudah\s+jadi|kapan\s+(jadi|selesai|beres)|lama\s+(banget|sekali|bgt)|belum\s+jadi|blm\s+jadi|telat|molor|mundur|deadline/i.test(String(ctx.message_text || ''));
const telatDitanya = projekTelat.length > 0 && tanyaProgres;
let bukaTiket = action === 'AUTO_REPLY' && !ticketFollowup && (pesanMedia || hargaDitunda || telatDitanya || (!isGreeting && (jenis === 'komplain' || kalimatJanji.some((k) => janjiCek.test(k)))));
// Projek telat: balasan wajib minta maaf dan tidak boleh memuat tanggal/perkiraan selesai (model kadang
// menulis "perkiraan selesai 12 Desember"). Bila dilanggar, pakai balasan baku dari data projek.
if (action === 'AUTO_REPLY' && telatDitanya && (!/maaf/i.test(reply) || /\b\d{1,2}\s+(jan|feb|mar|apr|mei|jun|jul|agu|agt|sep|okt|nov|des)[a-z]*\b|perkiraan\s+selesai|estimasi|besok|lusa|minggu\s+depan|\d+\s*hari\s+lagi/i.test(reply))) {
  const p = projekTelat[0];
  reply = `Mohon maaf kak, ${p.nama_projek || 'pesanannya'} mundur dari jadwal. Sekarang masih di tahap ${String(p.tahap || 'produksi').toLowerCase()}` +
    (Number.isFinite(Number(p.progress_persen)) && p.progress_persen !== null ? `, sekitar ${p.progress_persen}%` : '') + '. Perkembangannya segera kami kabari ya.';
  parsed.opsi = [];
}
if (bukaTiket && telatDitanya && !String(parsed.owner_question || '').trim()) {
  parsed.owner_question = projekTelat.slice(0, 3).map((p) => `Projek ${p.nama_projek || '-'} lewat deadline ${p.telat_hari || '?'} hari (tahap ${p.tahap || '-'}, ${p.progress_persen ?? '?'}%).`).join(' ') +
    ' Pelanggan menanyakan progress. Mohon kabari estimasi selesai.';
}
if (bukaTiket && !String(parsed.owner_question || '').trim()) parsed.owner_question = hargaDitunda ? 'Pelanggan menanyakan harga: ' + ctx.message_text + '. Bot menanyakan detail order dulu; mohon siapkan harganya.' : pesanMedia ? 'Pelanggan mengirim media (gambar/file). Mohon cek di WhatsApp dan tindak lanjuti.' : jenis === 'komplain' ? 'Pelanggan komplain. Mohon cek dan tindak lanjuti.' : 'Balasan otomatis menjanjikan pengecekan. Mohon cek dan kabari pelanggan.';

// OPSI JAWABAN dari AI: hanya untuk balasan otomatis biasa (bukan sapaan/tiket menunggu owner/kirim gambar)
const optionsOn = !/^(false|0|off|no|tidak)$/i.test(String((() => { try { return $env.WA_KNOWLEDGE_OPTIONS ?? ''; } catch (e) { return ''; } })()));
let options = (Array.isArray(parsed.opsi) ? parsed.opsi : [])
  .map((o) => String(o || '').replace(/^\s*(\d+[.)]|[-*•])\s*/, '').replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '').replace(/\s+/g, ' ').trim())
  .filter((o) => o && o.length <= 72);
options = options.filter((o, i) => options.findIndex((x) => x.toLowerCase() === o.toLowerCase()) === i).slice(0, 10);
// Langkah 9a ditanyakan tanpa tombol ("sudah ada desain atau butuh referensi?"): pasang opsi standarnya
if (action === 'AUTO_REPLY' && options.length < 2 && /(sudah\s+(ada|punya)|punya)\s+desain/i.test(reply) && /referensi/i.test(reply) && /\?\s*$/.test(reply)) options = ['Sudah ada desain', 'Butuh referensi'];
// Bertanya dengan opsi di alur order (bukan permintaan aset): kirim opsinya, jangan gambar
if (selectedAsset && !assetOverride && options.length >= 2 && /\?\s*$/.test(reply) && (jenis === 'alur_order' || menjawabOpsi || !assetRequest.kind)) selectedAsset = null;
if (!optionsOn || action !== 'AUTO_REPLY' || ticketFollowup || isGreeting || selectedAsset || options.length < 2) options = [];
// Daftar opsi yang tetap ditulis model di reply dibuang (opsi sudah tampil sebagai tombol/list).
// Kecuali opsi = nama projek SaViOr: kalimat progres tiap projek adalah jawaban, bukan daftar pilihan.
const opsiProjek = options.length > 0 && options.every((o) => projekSavior.some((p) => String(p?.nama_projek || '').toLowerCase() === o.toLowerCase()));
if (options.length && !opsiProjek) {
  const kunci = new Set(options.map((o) => o.toLowerCase()));
  reply = reply.split('\n').filter((line) => !kunci.has(line.replace(/^\s*(\d+[.)]|[-*•])\s*/, '').trim().toLowerCase())).join('\n').trim();
  // Kalimat yang menyebut dua opsi atau lebih ("Kaos, jaket, atau hoodie?") dibuang bila masih ada pertanyaan lain
  const kalimat = reply.match(/[^.!?\n]+[.!?]*\s*/g) || [reply];
  const sebutOpsi = (k) => options.filter((o) => k.toLowerCase().includes(o.toLowerCase())).length >= 2;
  const sisa = kalimat.filter((k) => !sebutOpsi(k)).join('').trim();
  if (sisa !== reply && /\?/.test(sisa)) reply = sisa;
}

// Pelanggan selalu dipanggil "kak", bukan "kamu"/"Anda"
// Nominal yang dieja dengan kata ("(dua juta empat ratus ... ribu)") dibuang: model sering salah mengeja
reply = reply.replace(/\s*\((?=[^)]*\b(juta|ribu|ratus|puluh|belas|rupiah)\b)[a-z\s]+\)/gi, '');
reply = reply.replace(/\b(kamu|anda)\b/gi, 'kakak');

// Alur order: konteks order selalu memuat produk yang disebut pelanggan (mis. "mau order kaos") supaya
// langkah berikutnya tidak menanyakan jenis produk lagi
const PRODUK_ORDER = ['kaos', 'polo', 'kemeja', 'jaket', 'hoodie', 'sweater', 'crewneck', 'jersey', 'topi', 'apron', 'lanyard', 'seragam', 'varsity', 'tote bag', 'batik'];
let konteksOrder = action === 'AUTO_REPLY' ? String(parsed.konteks_order || (menjawabOpsi && menjawabOpsi.konteks) || '').replace(/[|\n]/g, ' ').trim() : '';
const produkDisebut = PRODUK_ORDER.find((p) => new RegExp('\\b' + p + '\\b', 'i').test(String(ctx.message_text || '').replace(/kaos\s*kaki/gi, '')));
if (action === 'AUTO_REPLY' && (jenis === 'alur_order' || options.some((o) => /sudah ada desain/i.test(o))) && produkDisebut && !/produk:/i.test(konteksOrder)) {
  konteksOrder = ('produk: ' + produkDisebut + (konteksOrder ? '; ' + konteksOrder : '')).trim();
}
// GAMBAR DARI ADMIN (aturan 15): pelanggan me-reply gambar contoh yang dikirim admin/owner, atau mengetuk
// "Seperti contoh tadi". Gambar itu sudah jadi referensi desain: jangan minta file/gambar desain lagi,
// jangan kirim ulang gambar yang sama, dan konteks order mencatat desainnya.
const gambarAdmin = prep.gambarDariAdmin || null;
const pilihContohTadi = Boolean(menjawabOpsi) && /contoh\s+(tadi|itu|ini)/i.test(String(ctx.message_text || ''));
const gambarRef = gambarAdmin ? (gambarAdmin.dikutip || ((gambarAdmin.pelanggan_membalas_pesan || pilihContohTadi) ? gambarAdmin.terakhir : null)) : null;
if (gambarRef && action === 'AUTO_REPLY' && !pesanMedia && !ticketFollowup) {
  const konteksAda = [konteksOrder, menjawabOpsi && menjawabOpsi.konteks, ...(ctx.recent_messages || []).map((m) => m.konteks_order)].filter(Boolean).join('; ').toLowerCase();
  const produkGambar = String(gambarRef.produk || '').split('/').map((x) => x.trim()).filter(Boolean).join(' ');
  const mintaFileDesain = /\b(kirim(kan|in)?|share|lampirkan|upload|kasih)\b[^.?!\n]{0,40}\b(file|gambar|foto|desain|design|referensi)/i.test(reply) ||
    /sudah\s+ada\s+desain/i.test(reply) || options.some((o) => /sudah ada desain|butuh referensi/i.test(o));
  if (mintaFileDesain && !assetRequest.kind) {
    const berikut = !/jumlah|pcs|\d+\s*(pcs|pc|lusin)/.test(konteksAda) ? 'Untuk jumlahnya rencana berapa pcs kak?'
      : !/bahan/.test(konteksAda) ? 'Untuk bahannya mau pakai apa kak?'
      : !/sablon|bordir/.test(konteksAda) ? 'Untuk logo/tulisannya mau sablon atau bordir kak?'
      : 'Untuk kapan dibutuhkannya kak?';
    reply = 'Bisa kak, desainnya bisa kami buatkan seperti contoh itu ya.. ' + berikut;
    options = [];
    jenis = 'alur_order';
    // Balasan lama ("kirim filenya biar kami cek dulu") tidak berlaku lagi: tiket hanya bila harga ditunda
    bukaTiket = hargaDitunda;
  }
  if (selectedAsset && gambarRef.asset_id && selectedAsset.asset_id === gambarRef.asset_id && !assetRequest.kind) selectedAsset = null;
  if ((jenis === 'alur_order' || mintaFileDesain) && !/desain:/i.test(konteksOrder)) {
    const sisa = konteksOrder.replace(/contoh tadi:\s*[^;]*;?\s*/i, '').trim();
    konteksOrder = ['desain: ' + (gambarRef.asset_id ? 'contoh ' + gambarRef.asset_id : 'gambar dari admin'),
      !/produk:/i.test(sisa) && produkGambar ? 'produk: ' + produkGambar : '', sisa].filter(Boolean).join('; ');
  }
}
// Aturan 36b: pelanggan hanya bilang mau order tidak lama setelah admin mengirim gambar contoh. Model kadang
// memakai opsi 9a biasa; tombol "Seperti contoh tadi" selalu ditambahkan dan konteks mencatat gambarnya.
const terakhirAdmin = gambarAdmin && gambarAdmin.terakhir;
if (!gambarRef && terakhirAdmin && terakhirAdmin.asset_id && Number(terakhirAdmin.menit_lalu ?? 0) <= 1440 && action === 'AUTO_REPLY' &&
    options.some((o) => /^sudah ada desain$/i.test(o)) && !options.some((o) => /contoh tadi/i.test(o))) {
  options = ['Seperti contoh tadi', ...options];
  const produkTerakhir = String(terakhirAdmin.produk || '').split('/').map((x) => x.trim()).filter(Boolean).join(' ');
  if (!/contoh tadi:/i.test(konteksOrder)) konteksOrder = ['contoh tadi: ' + terakhirAdmin.asset_id,
    !/produk:/i.test(konteksOrder) && produkTerakhir ? 'produk: ' + produkTerakhir : '', konteksOrder].filter(Boolean).join('; ');
}
// Format konteks desain seragam: "desain: contoh <asset_id>" (model kadang menulis "desain: <asset_id>" atau
// "desain: gambar dari admin" walau gambar yang di-reply diketahui), supaya asset_id tidak hilang dari data lead
for (const g of [gambarRef, gambarAdmin && gambarAdmin.terakhir]) {
  if (!g || !g.asset_id) continue;
  const id = String(g.asset_id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  konteksOrder = konteksOrder.replace(new RegExp('desain:\\s*(contoh\\s+)?' + id + '\\b', 'i'), 'desain: contoh ' + g.asset_id);
}
const idGambarRef = (gambarRef && gambarRef.asset_id) || (terakhirAdmin && terakhirAdmin.asset_id) || '';
if (idGambarRef) konteksOrder = konteksOrder.replace(/desain:\s*(contoh\s+)?gambar\s+dari\s+admin/i, 'desain: contoh ' + idGambarRef);
// Langkah 9f: produk, model, dan warna sudah diketahui tetapi model AI tidak memilih gambar: kirim contoh
// produk yang sama yang paling mirip (warna disebut di deskripsi diutamakan)
const kLower = konteksOrder.toLowerCase();
// Warna baru diketahui di pesan ini (konteks sebelumnya belum punya warna): saatnya langkah 9f
const konteksSebelumnya = [menjawabOpsi && menjawabOpsi.konteks, ...(ctx.recent_messages || []).map((m) => m.konteks_order)].filter(Boolean).join('; ').toLowerCase();
const baruTahuWarna = /warna:/.test(kLower) && !/warna:/.test(konteksSebelumnya);
// Order ulang (aturan 18): desainnya projek sebelumnya, jadi tidak dikirimi contoh desain lain. Dikenali dari
// konteks "order ulang:" atau dari pesan pelanggan yang punya projek SaViOr (model kadang lupa menulis tagnya).
const orderUlang = /order ulang/.test(kLower + '; ' + konteksSebelumnya) || (projekSavior.length > 0 &&
  /order\s+(ulang|lagi)|pesan\s+(ulang|lagi)|repeat\s*order|re-?order|(sama|persis|kaya|kayak|seperti)\s+(yang\s+)?(kemarin|kmrn|sebelumnya|dulu|lalu)/i.test(String(ctx.message_text || '')));
if (action === 'AUTO_REPLY' && !selectedAsset && !gambarRef && !orderUlang && !/desain:|contoh tadi:/.test(kLower + '; ' + konteksSebelumnya) && (jenis === 'alur_order' || /produk:/.test(konteksSebelumnya)) && /produk:/.test(kLower) && /model:/.test(kLower) && /warna:/.test(kLower) && (baruTahuWarna || !/[?]\s*$/.test(reply.replace(/belum ada contoh[^?]*\?/i, '')) || /bentukan|yang mirip|contoh/i.test(reply))) {
  const produk = (kLower.match(/produk:\s*([a-z ]+?)([;,]|$)/) || [])[1]?.trim() || '';
  const warna = (kLower.match(/warna:\s*([a-z ]+?)([;,]|$)/) || [])[1]?.trim() || '';
  const model = (kLower.match(/model:\s*([a-z -]+?)([;,]|$)/) || [])[1]?.trim() || '';
  const kandidat = prep.knowledge.filter((e) => isImageEntry(e) && /^(contoh|referensi_model)/.test(String(e.asset_detail || e.asset_kind)) &&
    String(e.produk || '').toLowerCase().split('/').map((x) => x.trim()).includes(produk))
    .map((e) => { const t = [e.asset_description, e.asset_caption].join(' ').toLowerCase(); const tag = String(e.produk || '').split('/').length; return { e, skor: (warna && t.includes(warna) ? 2 : 0) + (model && t.includes(model) ? 1 : 0) + (String(e.asset_detail || '').startsWith('contoh_desain') ? 0.5 : 0) - tag * 0.3 }; })
    .sort((a, b) => b.skor - a.skor);
  if (kandidat.length) {
    selectedAsset = kandidat[0].e;
    reply = 'Ini kita ada bentukan design yang mirip ya kak, nanti warna dan modelnya bisa disesuaikan.';
    options = [];
  }
}

// "Berikut price list/daftar harga/size chart ..." tanpa gambar dan tanpa angka = pelanggan tidak menerima apa-apa:
// owner yang menjawab
if (action === 'AUTO_REPLY' && !selectedAsset && /\bberikut\b/i.test(reply) && /price\s*-?\s*list|daftar\s+harga|harga|size\s*-?\s*chart|katalog|contoh|gambar|foto/i.test(reply) && !/\d/.test(reply)) {
  action = 'ESCALATE';
  if (!String(parsed.owner_question || '').trim()) parsed.owner_question = 'Pelanggan bertanya: ' + ctx.message_text + '. Mohon kirim jawaban/gambarnya.';
}

// Emoji 🤗 tidak pernah dikirim ke pelanggan (permintaan owner), walau model menuliskannya
reply = reply.replace(/\s*🤗/gu, '').trim();

// BALASAN PENAHAN: eskalasi tidak boleh membuat chat menggantung. Pelanggan langsung dapat balasan
// singkat (teks tetap, bukan tulisan AI) sementara tiket menunggu jawaban owner di dashboard.
// Matikan dengan WA_ESCALATE_HOLDING_REPLY=false.
// AI gagal total tetapi pesannya hanya sapaan: balas sapaan biasa, tanpa tiket
if (action === 'ESCALATE' && llmFailReason && sapaanMurni) { action = 'AUTO_REPLY'; reply = 'Halo kak, ada yang bisa kami bantu?'; }
const penahanOn = !/^(false|0|off|no|tidak)$/i.test(String((() => { try { return $env.WA_ESCALATE_HOLDING_REPLY ?? ''; } catch (e) { return ''; } })()));
const teksPelanggan = String(ctx.message_text || '');
const replyPenahan = action !== 'ESCALATE' || !penahanOn ? ''
  : telatDitanya ? `Mohon maaf kak, ${projekTelat[0].nama_projek || 'pesanannya'} mundur dari jadwal. Sekarang masih di tahap ${String(projekTelat[0].tahap || 'produksi').toLowerCase()}, perkembangannya segera kami kabari ya.`
  : pesanMedia ? 'Baik kak, sudah kami terima. Kami cek dulu ya, nanti segera dikabari.'
  : /harga|biaya|berapa|price|ongkir|total|diskon|nego/i.test(teksPelanggan) ? 'Baik kak, untuk harganya kami hitungkan dulu ya. Nanti segera kami kabari.'
  : tanyaPesananSendiri ? 'Baik kak, kami cek dulu pesanannya ya. Nanti segera kami kabari.'
  : 'Baik kak, untuk yang ini kami cek dulu ya. Nanti segera kami kabari.';

return [{ json: {
  action,
  confidence: Number(parsed.confidence || 0),
  reply: action === 'AUTO_REPLY' ? reply : '',
  needs_summary: String(parsed.needs_summary || ('Pelanggan menanyakan: ' + ctx.message_text)).trim(),
  owner_question: String(parsed.owner_question || (llmFailReason ? 'Model AI gagal menjawab: ' + llmFailReason + (llmModel ? ' (model ' + llmModel + ')' : '') + '. Mohon jawab pelanggan ini.' : 'Mohon berikan jawaban yang boleh diteruskan ke pelanggan.')).trim(),
  llm_fail_reason: llmFailReason,
  llm_model: llmModel,
  customer_id: ctx.customer_id,
  customer_message: ctx.message_text,
  knowledge_used: prep.knowledge,
  selected_asset: action === 'AUTO_REPLY' ? selectedAsset : null,
  asset_override: assetOverride,
  is_greeting: isGreeting,
  options,
  konteks_order: konteksOrder.slice(0, 90),
  ticket_followup: ticketFollowup,
  jenis,
  buka_tiket: bukaTiket,
  reply_penahan: replyPenahan
} }];