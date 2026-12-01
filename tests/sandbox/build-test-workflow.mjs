// Buat salinan sandbox dari workflow utama (default: workflows/wa-admin-lengkap.json, file di repo,
// bukan export instance live). Setiap node WhatsApp (graph.facebook.com) diganti HTTP Request ke
// mock-whatsapp dengan nama node yang sama, sehingga koneksi dan referensi $('...') tetap berlaku.
// Semua credential dibuang: instance sandbox memang tidak punya token WhatsApp sama sekali.
//
//   node tests/sandbox/build-test-workflow.mjs [workflow.json]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const source = path.resolve(root, process.argv[2] || 'workflows/wa-admin-lengkap.json');
const out = path.join(here, 'wa-admin-sandbox.json');

const raw = JSON.parse(fs.readFileSync(source, 'utf8'));
const workflow = Array.isArray(raw) ? raw[0] : raw;
const MOCK = 'http://mock-whatsapp:8080';

const inner = (expr, fallback = "''") => {
  const s = String(expr ?? '').trim();
  if (s.startsWith('={{') && s.endsWith('}}')) return s.slice(3, -2).trim();
  if (s.startsWith('=')) return JSON.stringify(s.slice(1));
  return s ? JSON.stringify(s) : fallback;
};

let replaced = 0;
workflow.nodes = workflow.nodes.map((node) => {
  delete node.credentials;
  if (node.type === 'n8n-nodes-base.httpRequest' && /graph\.facebook\.com|WA_OPTIONS_GRAPH_URL/.test(String(node.parameters?.url))) {
    // Kirim Balasan dengan Opsi: HTTP ke Graph API -> mock, tanpa credential
    const p = { ...node.parameters };
    delete p.authentication; delete p.nodeCredentialType;
    p.url = `={{ "${MOCK}/" + ($env.WHATSAPP_GRAPH_VERSION || "v23.0") + "/sandbox/messages" }}`;
    replaced += 1;
    return { ...node, parameters: p };
  }
  if (node.type !== 'n8n-nodes-base.whatsApp') return node;
  replaced += 1;
  const p = node.parameters || {};
  const to = inner(p.recipientPhoneNumber);
  let body;
  if (p.messageType === 'image') {
    const caption = inner(p.additionalFields?.mediaCaption);
    body = `{ messaging_product: 'whatsapp', to: String(${to}), type: 'image', image: { caption: ${caption}, file_name: $binary.data?.fileName || '', mime_type: $binary.data?.mimeType || '', file_size: $binary.data?.fileSize || '' } }`;
  } else {
    body = `{ messaging_product: 'whatsapp', to: String(${to}), type: 'text', text: { body: String(${inner(p.textBody)}) } }`;
  }
  return {
    id: node.id,
    name: node.name,
    type: 'n8n-nodes-base.httpRequest',
    typeVersion: 4.2,
    position: node.position,
    ...(node.onError ? { onError: node.onError } : {}),
    parameters: {
      method: 'POST',
      url: `={{ "${MOCK}/" + ($env.WHATSAPP_GRAPH_VERSION || "v23.0") + "/sandbox/messages" }}`,
      sendBody: true,
      specifyBody: 'json',
      jsonBody: `={{ JSON.stringify(${body}) }}`,
      options: {},
    },
  };
});

// Pengaman: tidak boleh ada jalan keluar ke Meta atau ke n8n live
const text = JSON.stringify(workflow.nodes);
if (/graph\.facebook\.com/.test(text.replace(/WA_OPTIONS_GRAPH_URL[^"]*/g, ''))) throw new Error('Masih ada URL graph.facebook.com di workflow sandbox');
const leftover = workflow.nodes.filter((n) => /whatsApp$/i.test(n.type));
if (leftover.length) throw new Error(`Masih ada node WhatsApp: ${leftover.map((n) => n.name).join(', ')}`);

workflow.name = `${workflow.name} [SANDBOX TEST]`;
workflow.active = true;
delete workflow.shared;
fs.writeFileSync(out, JSON.stringify(workflow, null, 2));
process.stdout.write(`sandbox workflow: ${out} (${replaced} node WhatsApp diganti ke mock, sumber ${path.relative(root, source)})\n`);
