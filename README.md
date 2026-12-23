# medusa-poppy

Serve [Personal Agent Protocol (Poppy 1.0)](https://personalagentprotocol.org/docs/1.0/spec) discovery (`/.well-known/poppy.json`) and [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728) OAuth 2.0 protected-resource metadata (`/.well-known/oauth-protected-resource`) from Medusa v2 (`src/api/middlewares.ts`).

`medusa-poppy` only publishes discovery JSON—it does not run sign-in, issue tokens, or verify sessions. You bring the store and auth server; this validates your public config at startup, checks `Host` on each request, and keeps staging hosts or HTML storefront fallbacks from serving bogus metadata.

```sh
npm install medusa-poppy
```

Requires `@medusajs/framework` `^2.18.0` and Node.js `>=22.18` (ESM and CommonJS), subject to any higher Node minimum required by your Medusa release (for example, Medusa 2.25.x requires Node `>=22.22.0`). CI smoke-tests packed consumers on Medusa 2.18.0 / Node 22.22.0 (Express 4.22.3) and Medusa 2.25.1 / Node 24 (Express 5.3.0).

## Setup

In `src/api/middlewares.ts`:

```ts
import { defineMiddlewares } from "@medusajs/framework/http";
import { poppy } from "medusa-poppy";

export default defineMiddlewares({
  routes: poppy({
    organization: { name: "Acme", domain: "shop.example.com" },
  }),
});
```

`poppy()` returns exact-path `MiddlewareRoute` entries (`bodyParser: false`). To mount alongside existing middlewares, spread `poppy()` into `routes`:

```ts
export default defineMiddlewares({
  routes: [
    ...poppy({ organization: { name: "Acme", domain: "shop.example.com" } }),
    // ...your /store/* and /admin/* routes
  ],
});
```

Medusa reorders middleware routes internally, so global or wildcard (`/*`) guards can run before `poppy()` regardless of array order. Have wildcard auth or redirect guards call `next()` on `/.well-known/*`, and forward `/.well-known/*` from your front proxy to Medusa with `Host` preserved.

Test against `medusa develop` with your configured `Host` header (`localhost:9000` and unlisted hosts return a JSON `404`):

```sh
curl -i -H 'Host: shop.example.com' http://127.0.0.1:9000/.well-known/poppy.json
```

That returns `200` JSON with `protocol_version: "1.0"`, `organization`, and `web: {}` (guest browsing). To open the URL directly in a local browser during dev, add `"127.0.0.1:9000"` to `hosts`—Poppy requires a dotted domain or canonical IPv4 address, so `localhost` is rejected at startup.

## Commerce: UCP, MCP, and OAuth

Point discovery at the commerce, API, and OAuth endpoints your deployment already serves:

```ts
import { poppy, type PoppyOptions } from "medusa-poppy";

poppy({
  organization: { name: "Acme", domain: "shop.example.com" },
  extensions: { ucp: [{ version: "1" }] },
  agent: {
    protocols: [
      {
        type: "ucp",
        endpoint: "https://shop.example.com/.well-known/ucp",
        description: "Product, policy, cart, and order questions",
      },
    ],
  },
  apis: [
    {
      type: "mcp",
      url: "https://shop.example.com/mcp",
      description: "Catalog search, cart, and checkout tools",
    },
  ],
  oauth: {
    issuer: "https://auth.example.com",
    scopes_supported: ["dev.ucp.shopping.order:read"],
    scopes: { "dev.ucp.shopping.order:read": "Read order history and shipment status" },
    scope_hints: {
      "dev.ucp.shopping.order:read": { changes: "none", personal_data: true },
    },
  },
} satisfies PoppyOptions);
```

`extensions.ucp` advertises [Universal Commerce Protocol](https://ucp.dev) support at `https://<host>/.well-known/ucp` on the serving host. If that profile offers `dev.ucp.common.ask`, you can also list `type: "ucp"` in `agent.protocols` (requires `extensions.ucp` version `"1"` and a single host matching `https://<host>/.well-known/ucp`).

When `manageOAuthRoute` is `true`, `poppy()` auto-mounts `/.well-known/oauth-protected-resource` plus RFC 9728 subpaths for same-host `mcp` APIs (here `/.well-known/oauth-protected-resource/mcp` with `resource: "https://shop.example.com/mcp"`) and any `oauth.resourcePaths` (such as `["/store/orders"]`). List each protected resource URL—no trailing slash on the origin—in your authorization server's RFC 8414 `protected_resources`. On a headless API domain with no storefront HTML, set `web: { disabled: true }` alongside `apis` or `agent`.

## OAuth route ownership

`manageOAuthRoute` defaults to `true` when `oauth` or `supabaseUrl` is set and `false` otherwise.

Without an issuer, `/.well-known/oauth-protected-resource` is left untouched so plain Medusa returns its own `404`. If a wildcard fallback or storefront proxy answers unknown routes with `200 text/html` instead, pass `manageOAuthRoute: true` so agents get a clean JSON `404`.

If you configure `oauth` or `supabaseUrl` here while another route serves `/.well-known/oauth-protected-resource`, pass `manageOAuthRoute: false` and omit `oauth.scopes_supported` and `oauth.resourcePaths`. To keep issuer metadata live while pausing agent sign-in, set `oauth.disabled: true` (adds `auth.disabled: true` in `poppy.json`) and omit `scopes`, `scope_hints`, any non-empty `scopes_supported`, and `extensions["mediated-sign-in"]`. Avoid overlapping handlers on managed `/.well-known/*` paths.

## Options

Only `organization` is required. `poppy(options)` validates once at startup and throws `PoppyConfigError` (a `TypeError` subclass) on invalid hosts, non-`https://` URLs, `:443` ports, fragments, dot segments, or conflicting settings. Every field is public—keep secrets out of `PoppyOptions`.

| Option | Purpose |
| --- | --- |
| `organization` | Required `{ name, domain, logo_uri? }` (`domain` is a dotted DNS host or canonical IPv4 without scheme, path, or `:443`). |
| `hosts` | Exact `host` / `host:port` allowlist replacing `[organization.domain]`. Sets `organization.domain` and `resource` to the matched host. |
| `enabled` | `true` (default) serves configured documents; `false` returns JSON `404` on managed paths. |
| `manageOAuthRoute` | Defaults to `true` with `oauth` or `supabaseUrl`, `false` otherwise. |
| `web` | Defaults to `{}` (guest browsing); optional `browser_session_endpoint` (no trailing slash or query), `unscoped`, and `disabled`. |
| `apis` | `{ type: "mcp" \| "openapi", url, description }[]`. When `manageOAuthRoute` is `true`, same-host `mcp` URLs require a lowercase host, no query, and no root trailing slash. |
| `oauth` | `{ issuer, disabled?, scopes_supported?, resourcePaths?, scopes?, scope_hints? }` (`issuer` takes no query; omit `issuer` with `supabaseUrl`). |
| `auth` | Optional top-level `{ scopes?, scope_hints? }` (replaces inline `oauth.scopes` / `oauth.scope_hints` and auto-merges declared, browser, and mediated scopes into `scopes_supported`). |
| `supabaseUrl` | Supabase project origin (`https://<project>.supabase.co`, no query); derives `oauth.issuer` at `/auth/v1`. |
| `agent` | `{ protocols }` list (`{ type, endpoint, description, access? }`); `type: "poppy"` rejects trailing slashes and accepts `access` (`"session" \| "signed_in"`). |
| `tasks` | `{ endpoint }` HTTPS task service URL. |
| `extensions` | Standard names (`browser-control`, `disclosures`, `links`, `mediated-sign-in`, `operations`, `ucp`) or `<domain>/<name>` mapped to `{ version, endpoint?, ... }[]`. |
| `supported_versions` | Other `major.minor` versions mapped to distinct same-host `https://` URLs (single-host configs only). |

Exports `poppy` and types `PoppyOptions`, `Api`, `Extension`, `OAuth`, `Protocol`, and `ScopeHint`.

## Hosts, proxies, and HTTP behavior

`medusa-poppy` checks `req.headersDistinct.host` directly and ignores `X-Forwarded-Host` and `Forwarded` even when Express `trust proxy` is enabled. Duplicate `Host` headers, unlisted hosts, mismatched request-line authorities, and query strings (such as `?v=1`) return a JSON `404` (`{"statusCode":404}`). For multi-domain storefronts sharing one Medusa backend, list every public authority in `hosts`.

Managed routes answer `GET` and `HEAD` with `200`, return an empty `304` on `If-None-Match: *` and `412` on a non-`*` `If-Match`, and reject other HTTP methods on active documents with `405` (`Allow: GET, HEAD`). Responses append `Host` to any existing `Vary` header (preserving `Vary: Origin`), strip upstream `ETag`, `Last-Modified`, and CDN cache-control headers, and send `Cache-Control: no-store` plus `X-Content-Type-Options: nosniff` so cookies appended late by Express session middleware are never cached.

## Development

Requires Node.js 22.18+ (CI runs Node 22.22.0 and 24) with [`poppy-conformance`](https://github.com/switchfrog/poppy-conformance) built at `../poppy-conformance` (or `POPPY_CONFORMANCE`). Until `poppy-core` is published to npm, set `POPPY_CORE` to the absolute path of a locally packed `poppy-core` tarball (consumed by `smoke` from a temporary directory) and install it before running checks:

```sh
(cd ../../packages/poppy-core && npm ci --ignore-scripts && npm pack)
export POPPY_CORE="$PWD/../../packages/poppy-core/poppy-core-0.1.0.tgz"
npm install --no-save --ignore-scripts "$POPPY_CORE"
npm run typecheck
npm test
npm run conformance
npm run smoke
```

## License

[MIT](LICENSE)
