import { AsyncLocalStorage } from "node:async_hooks";

const DEFAULT_ORIGIN = "https://bishnupriyafuels.fnsventures.in";
const PROD_ORIGINS = [DEFAULT_ORIGIN, "https://fnsventures.github.io"];
const LOCAL_ORIGINS = ["http://localhost:3000", "http://127.0.0.1:3000"];

// Local dev origins only when the project opts in (ALLOW_LOCAL_ORIGINS=true on staging/local).
const ALLOWED_ORIGINS = new Set(
  Deno.env.get("ALLOW_LOCAL_ORIGINS") === "true" ? [...PROD_ORIGINS, ...LOCAL_ORIGINS] : PROD_ORIGINS
);

// Per-request origin. A module-level variable was shared by concurrent requests in one isolate,
// so a response could carry another request's origin after an await.
const originStore = new AsyncLocalStorage<string>();

function allowedOrigin(req: Request): string {
  const origin = req.headers.get("origin") || "";
  return ALLOWED_ORIGINS.has(origin) ? origin : DEFAULT_ORIGIN;
}

/** Wrap a Deno.serve handler so corsHeaders() answers for this request's origin. */
export function withCors(handler: (req: Request) => Response | Promise<Response>) {
  return (req: Request) => originStore.run(allowedOrigin(req), () => handler(req));
}

export function corsHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": originStore.getStore() ?? DEFAULT_ORIGIN,
    Vary: "Origin",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
}
