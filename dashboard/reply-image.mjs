// Gambar untuk balasan tiket dari dashboard. Owner bisa memilih aset gambar knowledge yang
// sudah ada di storage n8n, atau mengunggah file baru (disimpan ke storage/owner-replies/).
// Hasilnya path relatif di storage yang dikirim ke n8n (owner/command, field image_path);
// n8n membaca file itu dari /home/node/.n8n/storage lalu mengirimnya lewat WhatsApp.
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const REPLY_DIR = 'owner-replies';
// WhatsApp hanya menerima JPG/PNG untuk pesan gambar, maksimal 5 MB.
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const STORED_PATH = /^(owner-replies\/)?[\w.()+-][\w .()+-]{0,179}\.(jpe?g|png)$/i;
export const REPLY_FILE = /^[\w.()+-][\w .()+-]{0,179}\.(jpe?g|png)$/i;
// Baris pertama jawaban owner yang membawa gambar (ditulis n8n "Validasi Perintah Owner").
const MARKER = /^\[Gambar: ([^\]\n]+)\]\n?/;

export class ReplyImageError extends Error {}

// Pecah jawaban owner tersimpan jadi { image, text }.
export function parseOwnerAnswer(answer) {
  const raw = String(answer || '');
  const m = raw.match(MARKER);
  return m ? { image: m[1].trim(), text: raw.slice(m[0].length).trim() } : { image: '', text: raw.trim() };
}

function sniffMime(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return '';
}

// image: { path } untuk gambar yang sudah ada di storage, atau { upload: { name, data } }
// dengan data base64 (boleh data URL). Mengembalikan path relatif, atau '' bila tanpa gambar.
export async function resolveReplyImage(image, { storageDir, ticketCode, now = new Date() } = {}) {
  if (!image || (!image.path && !image.upload)) return '';
  if (!storageDir) throw new ReplyImageError('STORAGE_DIR belum diatur, gambar tidak bisa dikirim.');

  if (image.path) {
    const path = String(image.path).trim();
    if (!STORED_PATH.test(path)) throw new ReplyImageError('Gambar harus JPG atau PNG (WhatsApp tidak menerima format lain).');
    try {
      const s = await stat(join(storageDir, path));
      if (!s.isFile()) throw new Error();
      if (s.size > MAX_IMAGE_BYTES) throw new ReplyImageError('Gambar lebih dari 5 MB, WhatsApp akan menolaknya.');
    } catch (err) {
      if (err instanceof ReplyImageError) throw err;
      throw new ReplyImageError('File gambar tidak ditemukan di storage: ' + path);
    }
    return path;
  }

  const buf = Buffer.from(String(image.upload.data || '').replace(/^data:[^,]*,/, ''), 'base64');
  if (!buf.length) throw new ReplyImageError('File gambar kosong.');
  if (buf.length > MAX_IMAGE_BYTES) throw new ReplyImageError('Gambar lebih dari 5 MB, WhatsApp akan menolaknya.');
  const mime = sniffMime(buf);
  if (!mime) throw new ReplyImageError('Gambar harus JPG atau PNG (WhatsApp tidak menerima format lain).');
  const base = String(image.upload.name || 'gambar').replace(/\.[^.]*$/, '').replace(/[^\w.()+-]+/g, '-').replace(/^[-.]+|-+$/g, '').slice(0, 60) || 'gambar';
  const stamp = now.toISOString().replace(/\D/g, '').slice(0, 14);
  const name = `${String(ticketCode || 'TKT').replace(/[^\w-]/g, '')}-${stamp}-${base}.${mime === 'image/png' ? 'png' : 'jpg'}`;
  await mkdir(join(storageDir, REPLY_DIR), { recursive: true });
  await writeFile(join(storageDir, REPLY_DIR, name), buf);
  return `${REPLY_DIR}/${name}`;
}
