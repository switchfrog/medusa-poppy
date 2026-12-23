import assert from "node:assert/strict";
import { once } from "node:events";
import { request, type IncomingHttpHeaders } from "node:http";
import { test, type TestContext } from "node:test";
import express from "express";
import { poppy, type PoppyOptions } from "medusa-poppy";

const organization = { name: "Café", domain: "shop.example.com" };
const issuer = "https://auth.example.com/store";
const discovery = "/.well-known/poppy.json";
const metadata = "/.well-known/oauth-protected-resource";

async function serve(t: TestContext, options: Partial<PoppyOptions> = {}) {
  const app = express();
  app.set("trust proxy", true);
  app.use((req, res, next) => {
    if (req.headers.cookie) res.cookie("cart", "test");
    res.vary("Origin").set("CDN-Cache-Control", "public");
    res.set("Netlify-CDN-Cache-Control", "public");
    res.set("ETag", '"store"').set("Last-Modified", new Date(0).toUTCString());
    next();
  });
  for (const { matcher, middlewares } of poppy({ organization, ...options }))
    app.use(matcher, ...middlewares);
  app.use((_req, res) => res.send("store"));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => {
    server.close();
  });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  return (path: string, method = "GET", headers: IncomingHttpHeaders | string[] = {}) =>
    new Promise<{ status: number | undefined; headers: IncomingHttpHeaders; body: string }>(
      (resolve, reject) => {
        request(
          {
            hostname: "127.0.0.1",
            port: address.port,
            path,
            method,
            headers: Array.isArray(headers) ? headers : { host: organization.domain, ...headers },
          },
          (res) => {
            let body = "";
            res.setEncoding("utf8").on("data", (chunk) => (body += chunk));
            res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
            res.on("error", reject);
          },
        )
          .on("error", reject)
          .end();
      },
    );
}

test("snapshots public commerce declarations and separates protected resource scopes", async (t) => {
  const endpoint = "https://shop.example.com/support";
  const auth = {
    issuer,
    scopes: { orders: "Read orders" },
    scope_hints: { orders: { changes: "none", personal_data: true } },
  } as const;
  const features = {
    supported_versions: { "1.1": "https://Shop.Example.com" },
    web: { browser_session_endpoint: "https://shop.example.com/join", unscoped: true },
    apis: [{ type: "mcp", url: "https://shop.example.com/mcp", description: "Stock" }],
    tasks: { endpoint },
    agent: {
      protocols: [{ type: "poppy", endpoint, description: "Returns", access: "signed_in" }],
    },
    extensions: {
      ucp: [{ version: "1" }],
      "shop.example.com/gift": [{ version: "1", colors: ["red"] }],
    },
  } as const;
  const config = structuredClone({
    ...features,
    oauth: { ...auth, scopes_supported: ["orders", "orders"] },
  });
  const send = await serve(t, config);
  config.oauth.scopes_supported.push("admin");
  assert.deepEqual(JSON.parse((await send(discovery)).body), {
    protocol_version: "1.0",
    organization,
    ...features,
    auth,
  });
  assert.deepEqual(JSON.parse((await send(metadata)).body), {
    resource: "https://shop.example.com",
    authorization_servers: [issuer],
    scopes_supported: ["orders"],
  });
});

test("disabled discovery hides both owned documents without falling through", async (t) => {
  const send = await serve(t, { enabled: false, oauth: { issuer } });
  for (const path of [discovery, metadata]) {
    const result = await send(path);
    assert.equal(result.status, 404);
    assert.equal(result.headers["cache-control"], "no-store");
    assert.deepEqual(JSON.parse(result.body), { statusCode: 404 });
  }
});

test("mounts literal MCP and custom resource paths without capturing adjacent routes", async (t) => {
  const url = `https://${organization.domain}/mcp`;
  const send = await serve(t, {
    oauth: { issuer, resourcePaths: ["/store/v1.0/orders+"] },
    apis: [{ type: "mcp", url, description: "Find an order" }],
  });
  assert.equal(JSON.parse((await send(metadata + "/mcp")).body).resource, url);
  assert.equal((await send(metadata + "/store/v1.0/orders+")).status, 200);
  assert.equal((await send(metadata + "/store/v1x0/orders")).body, "store");
});

test("unowned routes stay with the store; reserving issuerless metadata yields a JSON miss", async (t) => {
  for (const options of [{}, { enabled: false }, { oauth: { issuer }, manageOAuthRoute: false }]) {
    const send = await serve(t, options);
    for (const path of [
      metadata,
      "/.well-known/ucp",
      discovery + "/",
      discovery + "/cart",
      "/store/carts",
      "/admin",
    ])
      assert.equal((await send(path)).body, "store");
  }
  const send = await serve(t, { manageOAuthRoute: true });
  const result = await send(metadata);
  assert.equal(result.status, 404);
  assert.equal(result.headers["cache-control"], "no-store");
  assert.deepEqual(JSON.parse(result.body), { statusCode: 404 });
});

test("rejects mismatched, ambiguous and unlisted request authorities", async (t) => {
  const send = await serve(t, {
    hosts: [organization.domain, "other.test", "shop.test:8443"],
    oauth: { issuer },
  });
  for (const path of [discovery, metadata]) {
    for (const denied of [
      await send(path, "GET", {
        host: "shop.test:8443:443",
        "x-forwarded-host": organization.domain,
      }),
      await send(path, "GET", ["Host", organization.domain, "Host", "other.test"]),
      await send("https://other.test" + path),
      await send(path + "?preview"),
    ]) {
      assert.equal(denied.status, 404);
      assert.equal(denied.headers["cache-control"], "no-store");
      assert.equal(denied.headers["cdn-cache-control"], undefined);
      assert.equal(denied.headers["netlify-cdn-cache-control"], undefined);
      assert.deepEqual(JSON.parse(denied.body), { statusCode: 404 });
    }
  }
});

test("both resources honor preconditions, methods, cookie privacy and existing Vary", async (t) => {
  const send = await serve(t, { oauth: { issuer, scopes_supported: [] } });
  assert(!("scopes_supported" in JSON.parse((await send(metadata)).body)));
  for (const path of [discovery, metadata]) {
    for (const method of ["GET", "HEAD"]) {
      const response = await send(path, method, { "if-match": "*" });
      assert.equal(response.status, 200);
      assert.equal(response.headers.vary, "Origin, Host");
      assert.equal(response.headers["x-content-type-options"], "nosniff");
      assert.equal(response.headers["cache-control"], "no-store");
      assert.equal(response.headers.etag, undefined);
      assert.equal(response.headers["last-modified"], undefined);
      assert.equal(!response.body, method === "HEAD");
      for (const tag of ["*", '"not-a-match"']) {
        const result = await send(path, method, { "if-none-match": tag, cookie: "cart=old" });
        assert.equal(result.status, tag === "*" ? 304 : 200);
        assert(result.headers["set-cookie"]);
        assert.equal(result.headers["cache-control"], "no-store");
        assert.equal(result.headers["cdn-cache-control"], undefined);
      }
      const failed = await send(path, method, { "if-match": '"missing"', "if-none-match": "*" });
      assert.equal(failed.status, 412);
      assert.equal(failed.headers["cache-control"], "no-store");
    }
    for (const method of ["POST", "OPTIONS", "PATCH", "PUT", "DELETE"]) {
      const result = await send(path, method);
      assert.equal(result.status, 405);
      assert.equal(result.headers.allow, "GET, HEAD");
    }
  }
});
