/** Despacha o arquivo para o extrator certo e devolve um Doc comum (ou null se não houver visualização). */
import { extOf } from "../paths";
import { isTextual } from "../mime";
import { ExtractError, parseDocx, parseOdf, parsePptx, parseXlsx } from "./office";
import { parseCsv, parseEpub, parseIpynb, parseRtf, parseText, parseZipListing } from "./misc";
import type { Doc } from "./model";
import { Zip, ZipError } from "./zip";

export { ExtractError } from "./office";
export { imageInfo } from "./misc";
export * from "./model";

export function canExtract(path: string, mime: string): boolean {
  const ext = extOf(path);
  return (
    ["docx", "docm", "dotx", "xlsx", "xlsm", "xltx", "pptx", "potx", "odt", "ods", "odp", "rtf", "epub", "ipynb", "csv", "tsv", "zip", "jar", "apk"].includes(ext) ||
    isTextual(path, mime)
  );
}

export function extractDocument(buf: Buffer, path: string, mime: string): Doc | null {
  const ext = extOf(path);
  try {
    switch (ext) {
      case "docx": case "docm": case "dotx": return parseDocx(new Zip(buf));
      case "xlsx": case "xlsm": case "xltx": return parseXlsx(new Zip(buf));
      case "pptx": case "potx": return parsePptx(new Zip(buf));
      case "odt": case "ods": case "odp": return parseOdf(new Zip(buf), ext);
      case "epub": return parseEpub(new Zip(buf));
      case "zip": case "jar": case "apk": return parseZipListing(new Zip(buf));
      case "rtf": return parseRtf(buf);
      case "ipynb": return parseIpynb(buf);
      case "csv": case "tsv": return parseCsv(buf, ext);
    }
    if (isTextual(path, mime)) return parseText(buf, ext);
    return null;
  } catch (e) {
    if (e instanceof ExtractError || e instanceof ZipError) throw new ExtractError(e.message);
    throw new ExtractError("Não consegui ler este arquivo: " + (e instanceof Error ? e.message : String(e)));
  }
}
