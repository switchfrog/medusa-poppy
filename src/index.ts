import type { IncomingMessage, ServerResponse } from "node:http";
import { createPoppy, staleHeaders, type PoppyOptions } from "poppy-core";

export type { Api, Extension, OAuth, PoppyOptions, Protocol, ScopeHint } from "poppy-core";

type Request = IncomingMessage & { originalUrl: string };
type Response = ServerResponse & { vary(field: string): unknown };

/** Spread into defineMiddlewares({ routes: [...] }) in src/api/middlewares.ts. */
export function poppy(options: PoppyOptions) {
  const { paths, respond } = createPoppy(options);

  function serve(req: Request, res: Response, next: () => void) {
    // Express strips the mount path; URL would normalize dot segments before comparison.
    const absolute = /^https?:\/\/([^/?#]*)(\/.*)$/i.exec(req.originalUrl);
    const raw = absolute?.[2] ?? req.originalUrl;
    const path = raw.split("?", 1)[0];
    const result = respond({
      path,
      method: req.method ?? "",
      // Node's headers.host discards duplicates; Express hostname also drops the port.
      host: raw === path ? req.headersDistinct.host : undefined,
      authority: absolute?.[1],
      ifMatch: req.headers["if-match"],
      ifNoneMatch: req.headers["if-none-match"],
    });
    if (!result) return next();
    const { status, headers, body } = result;
    res.statusCode = status;
    for (const name of staleHeaders) res.removeHeader(name);
    for (const [name, value] of Object.entries(headers)) {
      if (name === "Vary") res.vary(value);
      else res.setHeader(name, value);
    }
    res.end(body && status >= 400 ? JSON.stringify({ statusCode: status }) : body);
  }

  // Medusa string matchers would also disable body parsing on case and trailing-slash variants.
  return paths.map((path) => ({
    matcher: new RegExp("^" + path.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&") + "$"),
    bodyParser: false as const,
    middlewares: [serve],
  }));
}
