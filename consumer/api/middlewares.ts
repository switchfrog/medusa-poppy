import { defineMiddlewares } from "@medusajs/framework/http";
import { poppy } from "medusa-poppy";

export default defineMiddlewares({
  routes: [
    ...poppy({ organization: { name: "Acme", domain: process.env.STORE_DOMAIN! } }),
    {
      matcher: "/.well-known/oauth-protected-resource",
      middlewares: [(_req, res) => res.json({ owner: "store" })],
    },
  ],
});
