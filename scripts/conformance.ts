import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import express from "express";
import { poppy } from "medusa-poppy";

const suite = process.env.POPPY_CONFORMANCE ?? "../poppy-conformance";
const dir = mkdtempSync(join(tmpdir(), "medusa-poppy-tls-"));
const key = join(dir, "key.pem");
const cert = join(dir, "cert.pem");

async function check(tls: boolean, mode: string, official = false) {
  const app = express();
  const server = tls
    ? https.createServer({ key: readFileSync(key), cert: readFileSync(cert) }, app)
    : http.createServer(app);
  server.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    const domain = "127.0.0.1:" + address.port;
    const origin = (tls ? "https://" : "http://") + domain;
    const issuer = "https://" + domain;
    const hosts = official ? [domain] : [domain, "shop.example.com", "outlet.example.com:8443"];
    const oauth =
      mode === "none"
        ? undefined
        : {
            issuer,
            disabled: mode === "disabled",
            scopes: mode === "configured" ? { "orders:read": "View order history" } : undefined,
          };
    const routes = poppy({
      organization: { domain, name: "Shop" },
      hosts,
      oauth,
      manageOAuthRoute: true,
    });
    for (const { matcher, middlewares } of routes) app.use(matcher, ...middlewares);
    app.get("/.well-known/oauth-authorization-server", (_req, res) =>
      res.json({
        issuer,
        protected_resources: hosts.map((host) => "https://" + host),
        authorization_endpoint: issuer + "/authorize",
        token_endpoint: issuer + "/token",
        revocation_endpoint: issuer + "/revoke",
        grant_types_supported: ["refresh_token", "authorization_code"],
        scopes_supported: ["orders:read"],
      }),
    );
    app.use((_req, res) => res.send("store"));
    const args = official
      ? ["--run-official-validator"]
      : ["--allow-host", hosts[1], "--allow-host", hosts[2]];
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        join(suite, "dist/cli.js"),
        "--url",
        origin,
        "--oauth",
        mode,
        ...(oauth ? ["--issuer", issuer] : []),
        ...args,
      ],
      { env: { ...process.env, NODE_EXTRA_CA_CERTS: cert, POPPY_VALIDATOR_ALLOW_PRIVATE: "1" } },
    );
    console.log(origin, mode, stdout.trim());
  } finally {
    server.close();
  }
}

try {
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "ignore" },
  );
  for (const mode of ["none", "configured", "disabled"]) {
    await check(false, mode);
    await check(true, mode);
    if (process.env.POPPY_VALIDATOR) await check(true, mode, true);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
