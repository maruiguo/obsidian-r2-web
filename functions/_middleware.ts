import { err, type Env } from "./_shared";

// Fail-closed auth for /api/*.
//
// - If ACCESS_TEAM_DOMAIN + ACCESS_AUD are set: verify the Cloudflare Access
//   JWT (Cf-Access-Jwt-Assertion) against the team's JWKS. 401 on any failure.
// - If they are not set and ALLOW_UNAUTHENTICATED !== "1": 503. This prevents
//   the API from being wide open on pages.dev / preview domains if Access was
//   forgotten or only attached to a custom domain.
// - ALLOW_UNAUTHENTICATED=1 is for local development only.

interface Jwk {
  kid?: string;
  kty: string;
  n?: string;
  e?: string;
  [k: string]: unknown;
}

let jwksCache: { url: string; keys: Jwk[]; fetchedAt: number } | null = null;
const JWKS_TTL_MS = 60 * 60 * 1000;

function base64UrlToBytes(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=");
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function decodeJsonSegment(seg: string): Record<string, unknown> {
  return JSON.parse(new TextDecoder().decode(base64UrlToBytes(seg))) as Record<string, unknown>;
}

async function getJwks(teamDomain: string): Promise<Jwk[]> {
  const url = `https://${teamDomain}/cdn-cgi/access/certs`;
  if (jwksCache && jwksCache.url === url && Date.now() - jwksCache.fetchedAt < JWKS_TTL_MS) {
    return jwksCache.keys;
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`JWKS fetch failed: ${res.status}`);
  const data = (await res.json()) as { keys?: Jwk[] };
  const keys = data.keys ?? [];
  jwksCache = { url, keys, fetchedAt: Date.now() };
  return keys;
}

async function verifyAccessJwt(token: string, teamDomain: string, aud: string): Promise<boolean> {
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [headerSeg, payloadSeg, sigSeg] = parts;
  const header = decodeJsonSegment(headerSeg);
  const payload = decodeJsonSegment(payloadSeg);
  if (header.alg !== "RS256") return false;

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp <= now) return false;
  if (typeof payload.nbf === "number" && payload.nbf > now + 60) return false;
  if (payload.iss !== `https://${teamDomain}`) return false;
  const audClaim = payload.aud;
  const audOk = Array.isArray(audClaim) ? audClaim.includes(aud) : audClaim === aud;
  if (!audOk) return false;

  const keys = await getJwks(teamDomain);
  const jwk = keys.find((k) => k.kid === header.kid) ?? (keys.length === 1 ? keys[0] : undefined);
  if (!jwk) return false;
  const key = await crypto.subtle.importKey(
    "jwk",
    jwk as JsonWebKey,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signed = new TextEncoder().encode(`${headerSeg}.${payloadSeg}`);
  return crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, base64UrlToBytes(sigSeg) as BufferSource, signed as BufferSource);
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const url = new URL(context.request.url);
  if (!url.pathname.startsWith("/api/")) return context.next();

  const env = context.env;
  const teamRaw = (env.ACCESS_TEAM_DOMAIN ?? "").trim();
  const aud = (env.ACCESS_AUD ?? "").trim();

  if (teamRaw && aud) {
    const teamDomain = teamRaw.includes(".") ? teamRaw.replace(/^https?:\/\//, "").replace(/\/$/, "") : `${teamRaw}.cloudflareaccess.com`;
    const token = context.request.headers.get("Cf-Access-Jwt-Assertion");
    if (!token) return err("未登录或缺少 Cloudflare Access 凭证", 401);
    let ok = false;
    try {
      ok = await verifyAccessJwt(token, teamDomain, aud);
    } catch {
      ok = false;
    }
    if (!ok) return err("Cloudflare Access JWT 校验失败", 401);
    return context.next();
  }

  if (env.ALLOW_UNAUTHENTICATED === "1") return context.next();

  return err(
    "鉴权未配置：请设置 ACCESS_TEAM_DOMAIN 与 ACCESS_AUD 并挂载 Cloudflare Access（本地开发可设 ALLOW_UNAUTHENTICATED=1）",
    503,
  );
};
