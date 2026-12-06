// Tempel kode workflows/snippets/*.js ke node Code dengan nama yang sama di workflows/wa-admin-lengkap.json
// (dan workflows/sinkron-spk-knowledge.json untuk SNIPPETS_SPK).
//   node scripts/sync-snippets.mjs          # tulis perubahan
//   node scripts/sync-snippets.mjs --check  # hanya cek (exit 1 bila ada node yang berbeda dari snippet)
import fs from 'node:fs';
import path from 'node:path';
import { projectRoot } from './lib.mjs';

export const SNIPPETS = {
  'siapkan-keputusan-ai.js': 'Siapkan Keputusan AI',
  'parse-keputusan-ai.js': 'Parse Keputusan AI',
  'catat-lead-order.js': 'Siapkan Catat Lead',
  'catat-order-chat.js': 'Siapkan Catat Order',
  'catat-order-owner.js': 'Siapkan Order dari Owner',
  'opsi-balasan.js': 'Siapkan Pesan Opsi',
  'pecah-balasan.js': 'Pecah Balasan',
  'hasil-balasan-owner-wa.js': 'Hasil Balasan Owner WA',
  'siapkan-balasan-owner-wa.js': 'Siapkan Balasan Owner WA',
  'siapkan-kirim-jawaban.js': 'Siapkan Kirim Jawaban',
  'validasi-perintah-owner.js': 'Validasi Perintah Owner',
  'gabung-konteks-gambar.js': 'Gabung Konteks Gambar',
};
export const SNIPPETS_SPK = {
  'spk-ke-knowledge.js': 'Bangun Knowledge SPK',
  'buat-points-spk.js': 'Buat Points SPK',
};

const check = process.argv.includes('--check');
const changed = [];
for (const [rel, snippets] of [['workflows/wa-admin-lengkap.json', SNIPPETS], ['workflows/sinkron-spk-knowledge.json', SNIPPETS_SPK]]) {
  const file = path.join(projectRoot, rel);
  const original = fs.readFileSync(file, 'utf8');
  const data = JSON.parse(original);
  const workflow = Array.isArray(data) ? data[0] : data;
  const before = changed.length;
  for (const [snippet, nodeName] of Object.entries(snippets)) {
    const code = fs.readFileSync(path.join(projectRoot, 'workflows/snippets', snippet), 'utf8').trim();
    const node = workflow.nodes.find((n) => n.name === nodeName);
    if (!node) throw new Error(`Node "${nodeName}" tidak ada di ${rel}`);
    if (String(node.parameters.jsCode || '').trim() !== code) {
      changed.push(nodeName);
      node.parameters.jsCode = code;
    }
  }
  if (!check && changed.length > before) {
    // Format sama dengan file aslinya: satu baris dengan karakter non-ASCII ditulis \\uXXXX, atau JSON berindentasi
    fs.writeFileSync(file, original.startsWith('[\n') || original.startsWith('{\n')
      ? JSON.stringify(data, null, 2) + '\n'
      : JSON.stringify(data).replace(/[\u0080-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')));
  }
}
if (check) {
  if (changed.length) { console.error(`Node berbeda dari snippet: ${changed.join(', ')}`); process.exit(1); }
  console.log('Semua node sama dengan snippet.');
} else {
  console.log(changed.length ? `Diperbarui: ${changed.join(', ')}` : 'Tidak ada perubahan.');
}
