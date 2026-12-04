import { NextResponse } from "next/server";

// A página inicial não mostra nada de "site" — devolve um XML cru de
// AccessDenied, igual ao erro clássico de bucket S3. O visual de
// "This XML file does not appear to have any style information..." é
// desenhado automaticamente pelo próprio navegador quando o Content-Type é
// application/xml; não precisamos (nem devemos) recriar esse HTML/CSS.
export async function GET(request: Request) {
  const host = request.headers.get("host") || "cdn.files.joaoricardo.space";
  const userAgent = request.headers.get("user-agent") || "Unknown-Client";
  const forwardedFor = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "0.0.0.0";
  const country = request.headers.get("x-vercel-ip-country") || "BR";
  const city = request.headers.get("x-vercel-ip-city") || "Edge-Node";
  const vercelId = request.headers.get("x-vercel-id") || `gru1::${crypto.randomUUID().slice(0, 8)}`;

  const requestId = crypto.randomUUID().replace(/-/g, "").toUpperCase().slice(0, 16);
  const hostId = Buffer.from(`${host}::${vercelId}::edge-storage`).toString("base64");
  const timestamp = new Date().toISOString();

  const bucketName = process.env.GITHUB_REPO || "joaoricardo";
  const bucketOwner = process.env.GITHUB_OWNER || "0jrpg";
  const branch = process.env.GITHUB_BRANCH || "main";
  const rootPrefix = process.env.GITHUB_FILES_PATH || "files";

  const xml = 
import crypto from "node:crypto";

const KEY = Buffer.from(
  process.env.CDN_AES_KEY,
  "base64"
);

if (KEY.length !== 32) {
  throw new Error("CDN_AES_KEY must contain 32 bytes");
}

function encrypt(value) {
  const nonce = crypto.randomBytes(12);

  const cipher = crypto.createCipheriv(
    "aes-256-gcm",
    KEY,
    nonce
  );

  const ciphertext = Buffer.concat([
    cipher.update(value, "utf8"),
    cipher.final()
  ]);

  return {
    nonce: nonce.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64")
  };
}

function createResponse() {
  const data = {
    Status: "403 Forbidden",
    Code: "AccessDenied",
    Message: "Anonymous access denied",
    Endpoint: "cdn.files.joaoricardo.space",
    BucketName: "joaoricardo",
    Region: "sa-east-1",
    Engine: "GitHub-Edge-Object-Router/2.4"
  };

  const xml = Object.entries(data).map(([name, value]) => {
    const encrypted = encrypt(value);

    return `
  <${name}>
    <Nonce>${encrypted.nonce}</Nonce>
    <Tag>${encrypted.tag}</Tag>
    <Ciphertext>${encrypted.ciphertext}</Ciphertext>
  </${name}>`;
  }).join("");

  return `<?xml version="1.0" encoding="UTF-8"?>
<CDNResponse algorithm="AES-256-GCM"
             encoding="BASE64">
${xml}
</CDNResponse>`;
}

export default function handler(req, res) {
  res.setHeader("Content-Type", "application/xml; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, private");
  res.status(403).send(createResponse());
}


  return new NextResponse(xml, {
    status: 403,
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "no-store, max-age=0",
      "X-Amz-Request-Id": requestId,
      "X-Amz-Id-2": hostId,
    },
  });
}
