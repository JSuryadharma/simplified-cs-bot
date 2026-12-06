// Gabungkan dokumen knowledge SPK dengan vektor embedding (urutan sama dengan input), dan isi waktu
// untuk menu Knowledge dashboard:
//   created_at = pertama kali kelompok ini masuk knowledge (diambil dari point lama, tetap),
//   updated_at = terakhir isinya berubah (teks beda dari point lama), selain itu nilai lama,
//   synced_at  = sinkron terakhir.
const src = $('Bangun Knowledge SPK').first().json;
const data = [...($('Embedding Knowledge SPK').first().json.data || [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
if (data.length !== src.docs.length) throw new Error(`jumlah embedding (${data.length}) beda dengan jumlah dokumen (${src.docs.length})`);
const lama = {};
for (const p of $input.first().json.result || []) lama[String(p.id)] = p.payload || {};
const now = new Date().toISOString();
return [{ json: { points: src.docs.map((d, i) => {
  const old = lama[String(d.id)];
  const created = (old && (old.created_at || old.synced_at)) || now;
  const updated = old && old.text === d.payload.text ? (old.updated_at || created) : now;
  return { id: d.id, vector: data[i].embedding, payload: { ...d.payload, created_at: created, updated_at: updated, synced_at: now } };
}) } }];
