// Cloudflare Access in front of a board served anywhere but this machine.
// Cloudflare signs every request it lets through with a JWT in Cf-Access-Jwt-Assertion; the
// server checks that signature, the issuer (the team's domain) and the audience (the Access
// application's AUD tag), so a request that reaches the server any other way (straight to the
// VPS address, past Cloudflare) is refused. Keys come from the team's public certs endpoint.
import { createPublicKey, verify, type KeyObject } from "node:crypto";

type Jwk = Record<string, unknown> & { kid?: string };

export interface AccessConfig {
  /** The team domain, e.g. "myteam" for myteam.cloudflareaccess.com. */
  team: string;
  /** The Access application's Application Audience (AUD) tag. */
  audience: string;
}

export interface AccessIdentity {
  email: string | null;
  subject: string;
}

type Fetch = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const KEYS_TTL_MS = 60 * 60 * 1000;
const CLOCK_SKEW_S = 60;

export class AccessDenied extends Error {}

export function accessConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AccessConfig | null {
  const team = env.BOARDCHIEF_ACCESS_TEAM?.trim();
  const audience = env.BOARDCHIEF_ACCESS_AUD?.trim();
  if (!team && !audience) return null;
  if (!team || !audience) throw new Error("Set both BOARDCHIEF_ACCESS_TEAM and BOARDCHIEF_ACCESS_AUD, or neither.");
  if (!/^[a-z0-9-]+$/iu.test(team)) throw new Error("BOARDCHIEF_ACCESS_TEAM is the team name only, as in <team>.cloudflareaccess.com.");
  return { team, audience };
}

export function createAccessVerifier(config: AccessConfig, fetchImpl: Fetch = globalThis.fetch as unknown as Fetch, now: () => number = Date.now) {
  const issuer = `https://${config.team}.cloudflareaccess.com`;
  let keys = new Map<string, KeyObject>();
  let fetchedAt = 0;
  let loading: Promise<void> | null = null;

  async function loadKeys() {
    const response = await fetchImpl(`${issuer}/cdn-cgi/access/certs`);
    if (!response.ok) throw new AccessDenied(`Cloudflare Access keys could not be read (HTTP ${response.status}).`);
    const body = await response.json() as { keys?: Jwk[] };
    const next = new Map<string, KeyObject>();
    for (const jwk of body.keys ?? []) {
      if (typeof jwk.kid === "string") next.set(jwk.kid, createPublicKey({ key: jwk as never, format: "jwk" }));
    }
    keys = next;
    fetchedAt = now();
  }

  async function keyFor(kid: string) {
    const fresh = now() - fetchedAt < KEYS_TTL_MS;
    if (!fresh || !keys.has(kid)) {
      loading ??= loadKeys().finally(() => { loading = null; });
      await loading;
    }
    const key = keys.get(kid);
    if (!key) throw new AccessDenied("The Access token was signed with an unknown key.");
    return key;
  }

  return async function verifyAccessToken(token: string | undefined): Promise<AccessIdentity> {
    if (!token) throw new AccessDenied("Sign in through Cloudflare Access to open this board.");
    const parts = token.split(".");
    if (parts.length !== 3) throw new AccessDenied("The Access token is malformed.");
    const [rawHeader, rawPayload, rawSignature] = parts as [string, string, string];
    const header = decode(rawHeader) as { alg?: string; kid?: string };
    if (header.alg !== "RS256" || typeof header.kid !== "string") throw new AccessDenied("The Access token uses an unexpected signature.");
    const key = await keyFor(header.kid);
    const signed = verify("RSA-SHA256", Buffer.from(`${rawHeader}.${rawPayload}`), key, Buffer.from(rawSignature, "base64url"));
    if (!signed) throw new AccessDenied("The Access token signature is not valid.");
    const payload = decode(rawPayload) as { iss?: string; aud?: string | string[]; exp?: number; nbf?: number; email?: string; sub?: string };
    const seconds = now() / 1000;
    if (payload.iss !== issuer) throw new AccessDenied("The Access token is from another Cloudflare team.");
    const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!audiences.includes(config.audience)) throw new AccessDenied("The Access token is for another application.");
    if (typeof payload.exp !== "number" || payload.exp + CLOCK_SKEW_S < seconds) throw new AccessDenied("The Access session has ended; sign in again.");
    if (typeof payload.nbf === "number" && payload.nbf - CLOCK_SKEW_S > seconds) throw new AccessDenied("The Access token is not valid yet.");
    return { email: typeof payload.email === "string" ? payload.email : null, subject: String(payload.sub ?? "") };
  };
}

function decode(part: string): unknown {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    throw new AccessDenied("The Access token is malformed.");
  }
}
