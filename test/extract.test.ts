import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { extractDocument, toCsv, toHtmlBody, toMarkdown, toText, tables } from "../lib/extract";
import { mimeForExt } from "../lib/mime";

const load = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url));
const ex = (n: string) => extractDocument(load(n), n, mimeForExt(n))!;

describe("extratores", () => {
  it("docx: títulos, formatação, listas, tabela e metadados", () => {
    const d = ex("teste.docx");
    assert.equal(d.title, "Relatório de Teste");
    const md = toMarkdown(d);
    assert.match(md, /^# Introdução/m); assert.match(md, /^## Seção 2/m);
    assert.match(md, /\*\*negrito\*\*/); assert.match(md, /\*itálico\*/);
    assert.match(md, /^- item um/m); assert.match(md, /^1\. passo 1/m);
    assert.match(md, /\| c00 \| c01 \| c02 \|/);
    assert.match(toText(d), /acentuação ção/);
    const html = toHtmlBody(d);
    assert.match(html, /<h1>Introdução<\/h1>/); assert.match(html, /&lt;tags&gt; &amp;/); assert.ok(!html.includes("<tags>"));
  });
  it("xlsx: planilhas, tipos, datas, fórmulas e csv", () => {
    const d = ex("teste.xlsx");
    assert.deepEqual(d.sections.map((s) => s.title), ["Vendas", "Resumo"]);
    const rows = tables(d)[0].rows;
    assert.deepEqual(rows[0], ["Produto", "Qtd", "Preço", "Data", "Ativo"]);
    assert.deepEqual(rows[1], ["Caneta", 10, 2.5, "2026-11-29", true]);
    assert.equal(rows[2][3], "2026-01-02 13:30:00");
    assert.equal(rows[2][4], false);
    assert.equal(rows[4][0], "=A2&B2"); assert.equal(rows[5][2], 99);
    assert.equal(toCsv(tables(d)[0].rows).split("\n")[1], "Caneta,10,2.5,2026-11-29,true");
    assert.match(toMarkdown(d), /## Vendas/);
  });
  it("pptx: slides, listas, tabela e notas", () => {
    const d = ex("teste.pptx");
    assert.equal(d.sections.length, 2);
    assert.equal(d.sections[0].title, "Título do Slide");
    assert.match(toText(d), /Primeiro ponto/); assert.equal(d.sections[0].notes, "Nota do apresentador");
    assert.equal(d.sections[1].blocks.find((b) => b.type === "table") && (d.sections[1].blocks[0] as any).rows[1][1], "2");
  });
  it("csv com ; aspas e quebra de linha; rtf com acentos e unicode", () => {
    const c = ex("dados.csv");
    const rows = tables(c)[0].rows;
    assert.deepEqual(rows[1], ["Ana", "30", 'disse "oi"; tchau']);
    assert.equal(rows[2][2], "linha\nquebrada");
    const r = toText(ex("teste.rtf"));
    assert.match(r, /Olá mundo/); assert.match(r, /Segunda linha €/); assert.ok(!r.includes("Arial"));
  });
  it("arquivo corrompido vira erro amigável, não crash", () => {
    assert.throws(() => extractDocument(Buffer.from("isso não é zip"), "x.docx", ""), /ZIP|válido/);
  });
});
