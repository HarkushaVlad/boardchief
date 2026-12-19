import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { AccessDenied, accessConfigFromEnv, createAccessVerifier } from "../src/server/access.ts";
import { live } from "./live.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const NOW = Date.UTC(2026, 11, 12, 12);
const config = { team: "myteam", audience: "aud-123" };
const issuer = "https://myteam.cloudflareaccess.com";

function token(payload: Record<string, unknown>, key = privateKey, kid = "k1") {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const head = part({ alg: "RS256", kid, typ: "JWT" });
  const body = part(payload);
  return `${head}.${body}.${sign("RSA-SHA256", Buffer.from(`${head}.${body}`), key).toString("base64url")}`;
}

function verifier() {
  let fetches = 0;
  const fetchImpl = async (url: string) => {
    fetches += 1;
    assert.equal(url, `${issuer}/cdn-cgi/access/certs`);
    return { ok: true, status: 200, json: async () => ({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k1" }] }) };
  };
  return { verify: createAccessVerifier(config, fetchImpl, () => NOW), fetches: () => fetches };
}

const valid = { iss: issuer, aud: ["aud-123"], exp: NOW / 1000 + 600, nbf: NOW / 1000 - 10, email: "owner@example.com", sub: "u1" };

test("a token Cloudflare Access signed for this application lets the request in, keys fetched once", async () => {
  const { verify, fetches } = verifier();
  assert.deepEqual(await verify(token(valid)), { email: "owner@example.com", subject: "u1" });
  await verify(token(valid));
  assert.equal(fetches(), 1);
});

test("no token, a forged signature, another team, another app or an ended session are refused", async () => {
  const { verify } = verifier();
  await assert.rejects(verify(undefined), AccessDenied);
  await assert.rejects(verify("not.a.jwt.at-all"), AccessDenied);
  await assert.rejects(verify(token(valid, other.privateKey)), /signature is not valid/u);
  await assert.rejects(verify(token({ ...valid, iss: "https://evil.cloudflareaccess.com" })), /another Cloudflare team/u);
  await assert.rejects(verify(token({ ...valid, aud: ["someone-else"] })), /another application/u);
  await assert.rejects(verify(token({ ...valid, exp: NOW / 1000 - 3600 })), /session has ended/u);
  await assert.rejects(verify(token(valid, privateKey, "unknown")), /unknown key/u);
});

test("Access settings come in pairs from the environment", () => {
  assert.equal(accessConfigFromEnv({}), null);
  assert.deepEqual(accessConfigFromEnv({ BOARDCHIEF_ACCESS_TEAM: "myteam", BOARDCHIEF_ACCESS_AUD: "aud" }), { team: "myteam", audience: "aud" });
  assert.throws(() => accessConfigFromEnv({ BOARDCHIEF_ACCESS_TEAM: "myteam" }), /both/u);
  assert.throws(() => accessConfigFromEnv({ BOARDCHIEF_ACCESS_TEAM: "https://myteam.cloudflareaccess.com", BOARDCHIEF_ACCESS_AUD: "a" }), /team name only/u);
});

test("the app refuses requests without a valid Access token", async () => {
  const { openDb } = await import("../src/core/db.ts");
  const { Store } = await import("../src/core/store.ts");
  const { createApp } = await import("../src/server/app.ts");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const store = new Store(openDb(join(mkdtempSync(join(tmpdir(), "boardchief-access-")), "board.db")));
  const app = createApp(store, { ...live(store), sessionsRoot: join(tmpdir(), "boardchief-access-sessions"), mediaRoot: join(tmpdir(), "boardchief-access-media"), verifyAccess: async (token) => { if (token !== "good") throw new AccessDenied("Sign in through Cloudflare Access to open this board."); } });
  const refused = await app.request("/api/boards");
  assert.equal(refused.status, 403);
  assert.match((await refused.json() as { error: string }).error, /Sign in/u);
  assert.equal((await app.request("/api/boards", { headers: { "cf-access-jwt-assertion": "good" } })).status, 200);
});
