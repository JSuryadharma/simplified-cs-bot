// Gabung Konteks Gambar: data pelanggan (Hasil Customer) + gambar yang dikirim admin (rpc media_context):
// gambar yang sedang di-reply (quote) pelanggan dan gambar terakhir yang admin kirim (maks 3 hari).
// Dipakai Siapkan Keputusan AI supaya "samain kaya gini" / "boleh saya order" setelah gambar contoh
// dianggap memilih gambar itu sebagai referensi desain (tidak minta file desain lagi).
// Database belum punya rpc media_context (belum make db-migrate) atau gagal: konteks_gambar = null,
// alur lain tetap jalan seperti biasa.
// Sumber kode untuk node Code "Gabung Konteks Gambar" di workflows/wa-admin-lengkap.json
// (tempel ulang dengan: node scripts/sync-snippets.mjs; tes: node tests/referensi-gambar.test.mjs).
const ctx = $('Hasil Customer').first().json;
const raw = $input.first().json;
const v = Array.isArray(raw) ? (raw[0] ?? {}) : (raw?.result && Object.keys(raw).length === 1 ? raw.result : raw);
const ok = v && typeof v === 'object' && ('gambar_terakhir' in v || 'gambar_dikutip' in v);
return [{ json: { ...ctx, konteks_gambar: ok ? {
  membalas_pesan: Boolean(v.membalas_pesan),
  gambar_dikutip: v.gambar_dikutip || null,
  gambar_terakhir: v.gambar_terakhir || null,
} : null } }];
