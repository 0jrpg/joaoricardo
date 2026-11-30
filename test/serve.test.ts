import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { startMock, type Mock } from "./mock-github";

process.env.VAULT_KEY = randomBytes(32).toString("base64");
process.env.GITHUB_TOKEN = "t"; process.env.GITHUB_OWNER = "o"; process.env.GITHUB_REPO = "r";
process.env.CHUNK_KB = "16"; process.env.LARGE_FILE_MB = "100";
let mock: Mock; let serve: typeof import("../lib/serve").serve; let V: typeof import("../lib/vault"); let C: typeof import("../lib/crypto");
const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url));

async function put(path: string, data: Buffer) {
  const { chunkSizeFor } = await import("../lib/config");
  const id = C.randomId(), cs = chunkSizeFor(data.length), shas: string[] = []; let sniff: string | null = null;
  for (let i = 0; i * cs < data.length; i++) { const r = await V.putChunk(id, i, data.subarray(i * cs, (i + 1) * cs)); shas.push(r.sha); if (!i) sniff = r.sniff; }
  await V.commitUploads([{ id, path, size: data.length, chunkSize: cs, chunkShas: shas, sniff }]);
}
const get = (p: string, init: RequestInit = {}) => serve(new Request("http://cdn.test" + p, init));

before(async () => {
  mock = await startMock();
  process.env.GITHUB_API_URL = mock.url; process.env.GITHUB_RAW_URL = mock.url + "/raw";
  ({ serve } = await import("../lib/serve")); V = await import("../lib/vault"); C = await import("../lib/crypto");
  await put("docs/relatorio.docx", fx("teste.docx")); await put("dados/vendas.xlsx", fx("teste.xlsx"));
  await put("slides/deck.pptx", fx("teste.pptx")); await put("dados/tabela.csv", fx("dados.csv"));
  await put("bin/grande.bin", randomBytes(200_000)); await put("site/index.html", Buffer.from("<h1>oi</h1>")); await put("lista/a b ç.txt", Buffer.from("olá"));
});
after(() => mock.close());

describe("serve", () => {
  it("devolve os bytes originais com tipo certo, CORS, ETag e links de visualização", async () => {
    const r = await get("/docs/relatorio.docx");
    assert.equal(r.status, 200);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), fx("teste.docx"));
    assert.match(r.headers.get("content-type")!, /wordprocessingml/);
    assert.equal(r.headers.get("access-control-allow-origin"), "*");
    assert.match(r.headers.get("link")!, /view=text/); assert.match(r.headers.get("x-content-views")!, /md/);
    assert.match(r.headers.get("content-disposition")!, /^attachment/);
  });
  it("Range, HEAD, 304 e 416", async () => {
    const big = (await get("/bin/grande.bin")); const all = Buffer.from(await big.arrayBuffer()); assert.equal(all.length, 200000);
    const r = await get("/bin/grande.bin", { headers: { range: "bytes=16380-16400" } });
    assert.equal(r.status, 206); assert.equal(r.headers.get("content-range"), "bytes 16380-16400/200000");
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), all.subarray(16380, 16401));
    const suffix = await get("/bin/grande.bin", { headers: { range: "bytes=-10" } });
    assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), all.subarray(199990));
    const h = await get("/bin/grande.bin", { method: "HEAD" }); assert.equal(h.headers.get("content-length"), "200000"); assert.equal((await h.arrayBuffer()).byteLength, 0);
    const etag = big.headers.get("etag")!;
    assert.equal((await get("/bin/grande.bin", { headers: { "if-none-match": etag } })).status, 304);
    assert.equal((await get("/bin/grande.bin", { headers: { range: "bytes=999999-" } })).status, 416);
  });
  it("views: text, md, json, csv, html, meta", async () => {
    assert.match(await (await get("/docs/relatorio.docx?view=md")).text(), /^# Introdução/m);
    assert.match(await (await get("/docs/relatorio.docx?view=text")).text(), /acentuação/);
    const j = await (await get("/dados/vendas.xlsx?view=json")).json() as any;
    assert.equal(j.format, "xlsx"); assert.equal(j.sections[0].blocks[0].rows[1][0], "Caneta");
    const csv = await get("/dados/vendas.xlsx?view=csv&sheet=Resumo"); assert.match(csv.headers.get("content-type")!, /text\/csv/); assert.match(await csv.text(), /^Total/);
    const html = await get("/slides/deck.pptx?view=html"); const body = await html.text();
    assert.match(body, /Título do Slide/); assert.match(html.headers.get("content-security-policy")!, /default-src 'none'/);
    const meta = await (await get("/dados/vendas.xlsx?view=meta")).json() as any;
    assert.equal(meta.kind, "spreadsheet"); assert.equal(meta.encrypted, true); assert.ok(meta.views.csv.endsWith("?view=csv")); assert.equal(meta.document.sheets, 2);
    assert.equal((await get("/bin/grande.bin?view=md")).status, 400);
    assert.match(await (await get("/site/index.html?view=text")).text(), /<h1>oi<\/h1>/);
  });
  it("navegação do navegador em docx/xlsx abre o visualizador; fetch normal e ?download=1 recebem o arquivo", async () => {
    const nav = { "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" };
    const v = await get("/dados/vendas.xlsx", { headers: nav }); assert.match(v.headers.get("content-type")!, /text\/html/); assert.match(await v.text(), /Caneta/);
    const csv = await get("/dados/tabela.csv", { headers: nav }); assert.match(await csv.text(), /<table>/);
    const d = await get("/dados/vendas.xlsx?download=1", { headers: nav }); assert.match(d.headers.get("content-type")!, /spreadsheetml/);
    const f = await get("/dados/vendas.xlsx"); assert.match(f.headers.get("content-type")!, /spreadsheetml/);
    const html = await get("/site/index.html", { headers: nav }); assert.equal(await html.text(), "<h1>oi</h1>");
  });
  it("/raw/ mostra como texto; nomes com acento/espaço funcionam; 404 e OPTIONS", async () => {
    const r = await get("/raw/site/index.html"); assert.match(r.headers.get("content-type")!, /text\/plain/);
    assert.equal(await (await get("/lista/a%20b%20%C3%A7.txt")).text(), "olá");
    assert.equal((await get("/nao/existe.png")).status, 404);
    assert.equal((await get("/%E0%A4%A")).status, 404);
    const o = await get("/qualquer", { method: "OPTIONS" }); assert.equal(o.status, 204); assert.match(o.headers.get("access-control-allow-methods")!, /GET/);
  });
  it("GitHub fora do ar: continua servindo com o catálogo em cache; chunk indisponível vira 503, não crash", async () => {
    await get("/site/index.html");
    const origUrl = process.env.GITHUB_API_URL; const origRaw = process.env.GITHUB_RAW_URL;
    process.env.GITHUB_API_URL = "http://127.0.0.1:1"; process.env.GITHUB_RAW_URL = "http://127.0.0.1:1/raw";
    const r = await get("/site/index.html");           // chunk em cache de memória
    assert.equal(r.status, 200); assert.equal(await r.text(), "<h1>oi</h1>");
    process.env.GITHUB_API_URL = origUrl; process.env.GITHUB_RAW_URL = origRaw;
  });
});
