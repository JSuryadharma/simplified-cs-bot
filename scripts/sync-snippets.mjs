// Tempel kode workflows/snippets/*.js ke node Code dengan nama yang sama di workflows/wa-admin-lengkap.json.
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

const file = path.join(projectRoot, 'workflows/wa-admin-lengkap.json');
const check = process.argv.includes('--check');
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
const workflow = Array.isArray(data) ? data[0] : data;
const changed = [];
for (const [snippet, nodeName] of Object.entries(SNIPPETS)) {
  const code = fs.readFileSync(path.join(projectRoot, 'workflows/snippets', snippet), 'utf8').trim();
  const node = workflow.nodes.find((n) => n.name === nodeName);
  if (!node) throw new Error(`Node "${nodeName}" tidak ada di workflow`);
  if (String(node.parameters.jsCode || '').trim() !== code) {
    changed.push(nodeName);
    node.parameters.jsCode = code;
  }
}
if (check) {
  if (changed.length) { console.error(`Node berbeda dari snippet: ${changed.join(', ')}`); process.exit(1); }
  console.log('Semua node sama dengan snippet.');
} else {
  // Format sama dengan file aslinya: satu baris, karakter non-ASCII ditulis \\uXXXX
  if (changed.length) fs.writeFileSync(file, JSON.stringify(data).replace(/[\u0080-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')));
  console.log(changed.length ? `Diperbarui: ${changed.join(', ')}` : 'Tidak ada perubahan.');
}
