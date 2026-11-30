# CDN João Ricardo

CDN de arquivos sobre Next.js + GitHub, com **cofre criptografado**, painel admin com analytics e
**visualizações legíveis por agents** (docx, xlsx, pptx e vários outros formatos).

A homepage (`/`) continua sendo o mesmo XML clássico de "acesso negado".

## O que mudou

| Antes | Agora |
|---|---|
| Arquivos em texto puro no GitHub | **AES-256-GCM**, chave própria por arquivo; nada legível no repositório (nem nomes, nem tipos, nem mensagens de commit) |
| 1 arquivo = 1 arquivo | Cada arquivo vira **vários chunks** cifrados + manifesto; o site remonta tudo ao servir |
| Upload travava em ~4,5 MB (limite da Vercel) | Upload em chunks de até 3 MiB, 3 em paralelo, com retry; arquivos **> 25 MB** usam chunks maiores. Máx. 500 MB (configurável) |
| Cada acesso = 2 chamadas à API do GitHub | Catálogo em cache + ETag, chunks via `raw.githubusercontent.com`, cache de chunks em memória, `Range`, `ETag`/304 |
| Só "PDF reader" | Sem esse nome; docx, xlsx, pptx, odt/ods/odp, rtf, epub, ipynb, csv/tsv, zip, texto/código, imagens, mídia… |
| Cookie guardava a senha | Sessão assinada (HMAC) com validade, rate limit de login, checagem de origem |
| Painel simples | Seleção múltipla, mover (modal ou arrastando), renomear, excluir em lote, pastas, busca, grade/lista, prévia, fila de upload e **analytics** |
| Next 14.2.5 | **Next 15.5.29** (a linha 14 não recebeu os patches de segurança de 2026) |

## Como funciona

```
vault/index.enc                      catálogo cifrado (caminhos, tamanhos, tipos)
vault/o/ab/<id>/m.enc                manifesto cifrado do arquivo (permite reconstruir o catálogo)
vault/o/ab/<id>/00000.bin, 00001.bin chunks cifrados
```

- Leitura: catálogo → chunks → decifra → stream. Só os chunks do `Range` pedido são baixados.
- Escrita: chunks viram blobs; **um único commit atômico** grava chunks + manifestos + catálogo (com retry se a branch mudar).
- Cada chunk é autenticado e amarrado ao seu objeto e posição: chunk adulterado ou trocado vira erro, nunca lixo.
- Se o GitHub oscilar, o CDN continua servindo com o último catálogo e os chunks em cache (`stale-if-error`).

## Visualizações para agents e outros sites

Sem login, em qualquer arquivo suportado:

```
/pasta/relatorio.docx                 arquivo original
/pasta/relatorio.docx?view=text       texto puro
/pasta/relatorio.docx?view=md         Markdown
/pasta/relatorio.docx?view=json       JSON estruturado (mesmo esquema para todos os formatos)
/pasta/relatorio.docx?view=html       página de leitura (para humanos)
/pasta/vendas.xlsx?view=csv&sheet=Vendas   CSV de uma aba
/pasta/qualquer.coisa?view=meta       metadados (tipo, tamanho, dimensões, views disponíveis)
/pasta/qualquer.coisa?download=1      força download
/raw/pasta/arquivo                    como text/plain
```

Toda resposta traz `Link: <...>; rel="alternate"` e `X-Content-Views`, então um agent descobre sozinho
quais formatos existem. CORS liberado (`*`), `Range`, `ETag`, `HEAD`.
Ao abrir um docx/xlsx/pptx/csv/zip **no navegador** (navegação direta), aparece o visualizador;
`fetch`, `curl` e `<a download>` continuam recebendo o arquivo.

Limites: `.doc`/`.xls`/`.ppt` (binários antigos) e PDF não têm texto extraído (PDF abre direto no
navegador; os agents costumam ler PDF sozinhos). Visualizações valem até 25 MB; planilhas até 10 000 linhas × 256 colunas.

## Deploy (ordem importa)

1. **Gere a chave** e guarde uma cópia fora da Vercel:
   `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
2. Na Vercel, defina as variáveis de `.env.example` (obrigatórias: `ADMIN_PASSWORD`, `VAULT_KEY`, `GITHUB_TOKEN`, `GITHUB_OWNER`, `GITHUB_REPO`).
3. Apague `package-lock.json` antigo e rode `npm install` (Next 15 / React 19).
4. Faça o primeiro deploy como **preview** e teste: login, enviar um arquivo pequeno, enviar um de >5 MB, abrir pela URL.
5. Em **Sistema → Criptografar e migrar tudo**: cifra a pasta antiga `files/`, grava no cofre (mesmas URLs) e apaga os originais.
6. (Recomendado) Conecte um **Upstash Redis** (Vercel → Storage) para o analytics de acessos.

> **A `VAULT_KEY` é insubstituível.** Sem ela, nada no GitHub pode ser decifrado. Para trocar a chave:
> coloque a nova em `VAULT_KEY` e a antiga em `VAULT_KEY_PREVIOUS` (a antiga só lê).

## Pontos de atenção

- **Histórico do Git:** os arquivos antigos em texto puro continuam no histórico do repositório depois da migração. Se o repositório é público e havia algo sensível, use um repositório novo ou reescreva o histórico.
  Excluir um arquivo também mantém os blocos (cifrados) no histórico.
- **Analytics:** conta as requisições que chegam ao servidor; respostas do cache da edge não entram. Para contar tudo, use `CACHE_SMAXAGE=0` (mais carga no GitHub).
- **Rate limit do GitHub:** criar conteúdo tem limite (≈80/min). O painel agrupa uploads em lotes e refaz tentativas com espera; enviar centenas de arquivos pequenos leva um tempo.
- **Arquivos pequenos** viram 1 chunk (+ manifesto). Para dividir mais, reduza `CHUNK_KB`.
- Se você hospedar HTML de terceiros neste domínio, o JavaScript dele roda na mesma origem do `/admin`.

## Desenvolvimento

```
npm install
npm run dev
npm test     # 28 testes: cripto, cofre (com GitHub simulado), extratores, serve (Range/304/views)
```
