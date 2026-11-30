/**
 * "Sniffing": identifica o tipo real pelos primeiros bytes (assinatura),
 * ignorando a extensão. Formatos de texto não têm assinatura e caem na extensão.
 */
type Signature = { mime: string; match: (b: Uint8Array) => boolean };

function bytesEqual(b: Uint8Array, off: number, exp: number[]): boolean {
  if (b.length < off + exp.length) return false;
  for (let i = 0; i < exp.length; i++) if (b[off + i] !== exp[i]) return false;
  return true;
}
const ascii = (b: Uint8Array, off: number, s: string) => bytesEqual(b, off, Array.from(s).map((c) => c.charCodeAt(0)));

function isBmp(b: Uint8Array): boolean {
  // "BM" sozinho dá falso positivo em texto ("BMW..."): confere o cabeçalho DIB.
  if (!ascii(b, 0, "BM") || b.length < 18) return false;
  const dib = b[14] | (b[15] << 8) | (b[16] << 16) | (b[17] << 24);
  return [12, 40, 52, 56, 64, 108, 124].includes(dib) && b[6] === 0 && b[7] === 0 && b[8] === 0 && b[9] === 0;
}

const SIGNATURES: Signature[] = [
  { mime: "image/png", match: (b) => bytesEqual(b, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  { mime: "image/jpeg", match: (b) => bytesEqual(b, 0, [0xff, 0xd8, 0xff]) },
  { mime: "image/gif", match: (b) => ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a") },
  { mime: "image/webp", match: (b) => ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP") },
  { mime: "image/bmp", match: isBmp },
  { mime: "image/x-icon", match: (b) => bytesEqual(b, 0, [0x00, 0x00, 0x01, 0x00]) },
  { mime: "image/avif", match: (b) => ascii(b, 4, "ftypavif") },
  { mime: "application/pdf", match: (b) => ascii(b, 0, "%PDF") },
  { mime: "audio/wav", match: (b) => ascii(b, 0, "RIFF") && ascii(b, 8, "WAVE") },
  { mime: "audio/ogg", match: (b) => ascii(b, 0, "OggS") },
  { mime: "audio/flac", match: (b) => ascii(b, 0, "fLaC") },
  { mime: "audio/mpeg", match: (b) => ascii(b, 0, "ID3") || bytesEqual(b, 0, [0xff, 0xfb]) || bytesEqual(b, 0, [0xff, 0xf3]) || bytesEqual(b, 0, [0xff, 0xf2]) },
  { mime: "video/webm", match: (b) => bytesEqual(b, 0, [0x1a, 0x45, 0xdf, 0xa3]) },
  { mime: "video/mp4", match: (b) => ascii(b, 4, "ftyp") },
  { mime: "font/woff", match: (b) => ascii(b, 0, "wOFF") },
  { mime: "font/woff2", match: (b) => ascii(b, 0, "wOF2") },
  { mime: "font/ttf", match: (b) => bytesEqual(b, 0, [0x00, 0x01, 0x00, 0x00]) || ascii(b, 0, "true") },
  { mime: "font/otf", match: (b) => ascii(b, 0, "OTTO") },
  { mime: "application/gzip", match: (b) => bytesEqual(b, 0, [0x1f, 0x8b]) },
  { mime: "application/x-7z-compressed", match: (b) => bytesEqual(b, 0, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]) },
  { mime: "application/vnd.rar", match: (b) => ascii(b, 0, "Rar!") },
  { mime: "application/wasm", match: (b) => bytesEqual(b, 0, [0x00, 0x61, 0x73, 0x6d]) },
  {
    mime: "application/zip",
    match: (b) => bytesEqual(b, 0, [0x50, 0x4b, 0x03, 0x04]) || bytesEqual(b, 0, [0x50, 0x4b, 0x05, 0x06]) || bytesEqual(b, 0, [0x50, 0x4b, 0x07, 0x08]),
  },
];

export function sniffMimeType(buffer: ArrayBuffer | Uint8Array): string | null {
  const bytes = buffer instanceof Uint8Array ? buffer.subarray(0, 32) : new Uint8Array(buffer.slice(0, 32));
  for (const sig of SIGNATURES) if (sig.match(bytes)) return sig.mime;
  return null;
}
