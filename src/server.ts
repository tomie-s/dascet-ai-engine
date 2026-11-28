import "dotenv/config";
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { type Config, ConfigError, loadConfig } from "./config.js";
import { runAgent } from "./lib/agent.js";
import { createRateLimiter } from "./lib/rate-limit.js";
import { createServices } from "./lib/services.js";
import { createRecommendRoute } from "./routes/recommend.js";

function loadConfigOrExit(): Config {
  try {
    return loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }
}

// The one place the app is assembled: validated config, then the provider clients
// (built once), then the routes. Nothing else reads the environment.
const config = loadConfigOrExit();
const services = createServices(config);

const app = createApp({
  recommend: createRecommendRoute((turns, { signal, stats }) =>
    runAgent(turns, services, {
      includeUsage: config.includeUsage,
      model: config.agentModel,
      signal,
      stats,
    })
  ),
  // Production only, so local eval runs (43 requests back to back) are not limited.
  rateLimiter: config.production ? createRateLimiter() : undefined,
});

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`Dascet AI Engine listening on port ${info.port}`);
});

const SHUTDOWN_TIMEOUT_MS = 10_000;

// Railway sends SIGTERM on every redeploy: stop accepting connections and let
// in-flight requests finish, but never hang past the timeout.
function shutdown(signal: NodeJS.Signals) {
  console.log(`${signal} received, closing server`);
  server.close((error) => process.exit(error ? 1 : 0));
  setTimeout(() => process.exit(1), SHUTDOWN_TIMEOUT_MS).unref();
}

process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
