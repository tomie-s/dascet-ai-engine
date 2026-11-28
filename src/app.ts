import { serveStatic } from "@hono/node-server/serve-static";
import { type ErrorHandler, Hono, type MiddlewareHandler } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { errorLogFields, UNEXPECTED_ERROR_MESSAGE } from "./lib/errors.js";

export { UNEXPECTED_ERROR_MESSAGE };

/** Logs only allowlisted fields: an error's message and properties can carry request details. */
export const handleUnexpectedError: ErrorHandler = (error, context) => {
  console.error("Unhandled request error", errorLogFields(error));
  return context.json({ error: UNEXPECTED_ERROR_MESSAGE }, 500);
};

export type AppOptions = {
  /** The POST /recommend route (createRecommendRoute). */
  recommend: Hono;
  /** Applied to POST /recommend only, so other methods, the page, and /health never use the budget. */
  rateLimiter?: MiddlewareHandler;
  /** The demo page's folder, relative to the working directory. */
  publicDir?: string;
};

/**
 * The demo page loads only its own files and calls only this origin, so the policy allows
 * nothing else: no inline scripts, no other sites, no framing. The API's own responses get
 * the same headers.
 */
const pageHeaders = secureHeaders({
  contentSecurityPolicy: {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'"],
    styleSrc: ["'self'"],
    imgSrc: ["'self'"],
    connectSrc: ["'self'"],
    formAction: ["'self'"],
    frameAncestors: ["'none'"],
    baseUri: ["'none'"],
    objectSrc: ["'none'"],
  },
  xFrameOptions: "DENY",
  referrerPolicy: "no-referrer",
});

export function createApp({ recommend, rateLimiter, publicDir = "public" }: AppOptions) {
  const app = new Hono();

  app.use(pageHeaders);
  app.get("/health", (context) => context.json({ status: "ok" }));
  if (rateLimiter) app.post("/recommend", rateLimiter);
  app.route("/recommend", recommend);
  // GET / serves public/index.html: the demo page, on the same origin as the API.
  // no-cache: browsers check for a newer copy on every load, so a deploy shows at once.
  app.get(
    "/*",
    async (context, next) => {
      await next();
      if (context.res.ok) context.res.headers.set("Cache-Control", "no-cache");
    },
    serveStatic({ root: publicDir })
  );
  app.notFound((context) => context.json({ error: "Not found." }, 404));
  app.onError(handleUnexpectedError);

  return app;
}
