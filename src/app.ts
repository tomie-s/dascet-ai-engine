import { type ErrorHandler, Hono, type MiddlewareHandler } from "hono";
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
  /** Applied to POST /recommend only, so other methods and /health never use the budget. */
  rateLimiter?: MiddlewareHandler;
};

export function createApp({ recommend, rateLimiter }: AppOptions) {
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
