import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import { asValue } from "@medusajs/framework/awilix";
import { configManager } from "@medusajs/framework/config";
import { ApiLoader } from "@medusajs/framework/http";
import { createMedusaContainer } from "@medusajs/framework/utils";

async function check() {
  console.log(`Running Medusa consumer on Node ${process.version}`);
  const app = express();
  const container = createMedusaContainer();
  container.register("logger", asValue(console));
  app.use((req, _res, next) => {
    Object.assign(req, { scope: container.createScope() });
    next();
  });
  configManager.loadConfig({
    projectConfig: {},
    baseDir: __dirname,
    throwOnValidationError: false,
  });
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    const domain = `127.0.0.1:${address.port}`;
    process.env.STORE_DOMAIN = domain;
    await new ApiLoader({ app, container, sourceDir: `${__dirname}/api` }).load();
    app.get("/.well-known/ucp", (_req, res) => res.json({ owner: "ucp" }));
    const origin = `http://${domain}`;
    const headers = { "content-type": "application/json" };
    const path = "/.well-known/poppy.json";
    app.post(path + "/", (req, res) => res.json(req.body));
    const get = (path: string) => fetch(origin + path, { headers });
    const response = await get(path);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      protocol_version: "1.0",
      organization: { name: "Acme", domain },
      web: {},
    });
    assert.equal((await fetch(origin + path, { headers, method: "POST", body: "{" })).status, 405);
    const sibling = await fetch(origin + path + "/", {
      headers,
      method: "POST",
      body: '{"cart":1}',
    });
    assert.deepEqual(await sibling.json(), { cart: 1 });
    assert.deepEqual(await (await get("/.well-known/oauth-protected-resource")).json(), {
      owner: "store",
    });
    assert.deepEqual(await (await get("/.well-known/ucp")).json(), { owner: "ucp" });
    assert.match(await (await get("/store/products")).text(), /Publishable API key required/);
    assert.equal(typeof (await import("medusa-poppy")).poppy, "function");
  } finally {
    server.close();
  }
}

void check();
