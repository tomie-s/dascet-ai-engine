import { type ErrorHandler, Hono, type MiddlewareHandler } from "hono";
import { errorLogFields, UNEXPECTED_ERROR_MESSAGE } from "./lib/errors.js";
import { createRateLimiter } from "./lib/rate-limit.js";
import { recommendRoute } from "./routes/recommend.js";

export { UNEXPECTED_ERROR_MESSAGE };

/** Logs only allowlisted fields: an error's message and properties can carry request details. */
export const handleUnexpectedError: ErrorHandler = (error, context) => {
  console.error("Unhandled request error", errorLogFields(error));
  return context.json({ error: UNEXPECTED_ERROR_MESSAGE }, 500);
};

export type AppOptions = {
  /** Applied to POST /recommend only, so other methods and /health never use the budget. */
  rateLimiter?: MiddlewareHandler;
  recommend?: Hono;
};

export function createApp({ rateLimiter, recommend = recommendRoute }: AppOptions = {}) {
  const app = new Hono();

  app.get("/", (context) =>
    context.json({
      name: "Dascet AI Engine",
      status: "running",
      endpoints: {
        health: "GET /health",
        recommend: "POST /recommend",
      },
    })
  );
  app.get("/health", (context) => context.json({ status: "ok" }));
  if (rateLimiter) app.post("/recommend", rateLimiter);
  app.route("/recommend", recommend);
  app.notFound((context) => context.json({ error: "Not found." }, 404));
  app.onError(handleUnexpectedError);

  return app;
}

// Production only, so local eval runs (43 requests back to back) are not limited.
export const app = createApp({
  rateLimiter: process.env.NODE_ENV === "production" ? createRateLimiter() : undefined,
});
