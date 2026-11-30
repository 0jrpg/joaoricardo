/** Leitor ZIP mínimo (sem dependências): diretório central + inflate do Node. */
import { inflateRawSync } from "node:zlib";

export type ZipEntry = {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  offset: number;
  modified: Date | null;
  isDir: boolean;
};

export class ZipError extends Error {}

export class Zip {
  entries: ZipEntry[] = [];
  private byName = new Map<string, ZipEntry>();

  constructor(private buf: Buffer) {
    const min = Math.max(0, buf.length - 65557);
    let eocd = -1;
    for (let i = buf.length - 22; i >= min; i--) {
      if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new ZipError("Não é um ZIP válido (diretório central não encontrado).");
    const total = buf.readUInt16LE(eocd + 10);
    let p = buf.readUInt32LE(eocd + 16);
    if (total === 0xffff || p === 0xffffffff) throw new ZipError("ZIP64 não suportado.");
    for (let i = 0; i < total && p + 46 <= buf.length; i++) {
      if (buf.readUInt32LE(p) !== 0x02014b50) break;
      const flags = buf.readUInt16LE(p + 8);
      const method = buf.readUInt16LE(p + 10);
      const time = buf.readUInt16LE(p + 12);
      const date = buf.readUInt16LE(p + 14);
      const csize = buf.readUInt32LE(p + 20);
      const size = buf.readUInt32LE(p + 24);
      const nlen = buf.readUInt16LE(p + 28);
      const elen = buf.readUInt16LE(p + 30);
      const clen = buf.readUInt16LE(p + 32);
      const offset = buf.readUInt32LE(p + 42);
      const name = buf.subarray(p + 46, p + 46 + nlen).toString(flags & 0x800 ? "utf8" : "latin1");
      const modified = date
        ? new Date(Date.UTC(((date >> 9) & 0x7f) + 1980, ((date >> 5) & 0xf) - 1, date & 0x1f, (time >> 11) & 0x1f, (time >> 5) & 0x3f, (time & 0x1f) * 2))
        : null;
      const e: ZipEntry = { name, method, compressedSize: csize, size, offset, modified, isDir: name.endsWith("/") };
      this.entries.push(e);
      this.byName.set(name, e);
      p += 46 + nlen + elen + clen;
    }
  }

  has(name: string) { return this.byName.has(name); }

  /** Lê e descomprime uma entrada (com teto de tamanho contra zip-bomb). */
  read(name: string, maxBytes = 64 * 1024 * 1024): Buffer | null {
    const e = this.byName.get(name);
    if (!e) return null;
    const o = e.offset;
    if (o + 30 > this.buf.length || this.buf.readUInt32LE(o) !== 0x04034b50) throw new ZipError("Entrada ZIP corrompida.");
    const start = o + 30 + this.buf.readUInt16LE(o + 26) + this.buf.readUInt16LE(o + 28);
    const raw = this.buf.subarray(start, start + e.compressedSize);
    if (e.method === 0) return raw;
    if (e.method === 8) {
      try {
        return inflateRawSync(raw, { maxOutputLength: maxBytes });
      } catch (err) {
        throw new ZipError(/maxOutputLength|larger than/i.test(String(err)) ? "Conteúdo descomprimido grande demais para visualizar." : "Entrada ZIP corrompida.");
      }
    }
    throw new ZipError(`Método de compressão ${e.method} não suportado.`);
  }

  text(name: string, maxBytes?: number): string | null {
    const b = this.read(name, maxBytes);
    return b ? b.toString("utf8").replace(/^\uFEFF/, "") : null;
  }
}
