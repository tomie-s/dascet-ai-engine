import { z } from "zod";
import { DEFAULT_AGENT_MODEL } from "./lib/tools.js";

const envSchema = z.object({
  SUPABASE_URL: z.string().trim().pipe(z.url()),
  SUPABASE_SERVICE_ROLE_KEY: z.string().trim().min(1),
  VOYAGE_API_KEY: z.string().trim().min(1),
  ANTHROPIC_API_KEY: z.string().trim().min(1),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
});

export type Config = {
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
  voyageApiKey: string;
  anthropicApiKey: string;
  port: number;
  /** AGENT_MODEL overrides the default model, for evaluation runs only. */
  agentModel: string;
  /** EVAL_INCLUDE_USAGE=1 adds token counts to each response, for local evaluation only. */
  includeUsage: boolean;
  /** NODE_ENV=production turns on the rate limits. */
  production: boolean;
};

export class ConfigError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid configuration:\n${issues.map((issue) => `  - ${issue}`).join("\n")}`);
    this.name = "ConfigError";
  }
}

/**
 * Validates the server's environment, reporting every problem at once.
 * Messages name variables only — secret values are never included. This is the
 * only place the server reads the environment.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  const issues = parsed.success
    ? []
    : parsed.error.issues.map((issue) => {
        const name = issue.path.join(".");
        const value = env[name];
        return value === undefined || value.trim() === ""
          ? `${name} is required`
          : `${name} is invalid (${issue.message})`;
      });

  // Usage counts are for local evaluation only and must never reach production clients.
  if (env.NODE_ENV === "production" && env.EVAL_INCLUDE_USAGE?.trim()) {
    issues.push("EVAL_INCLUDE_USAGE must not be set in production");
  }

  if (!parsed.success || issues.length > 0) throw new ConfigError(issues);

  const values = parsed.data;
  return {
    supabaseUrl: values.SUPABASE_URL,
    supabaseServiceRoleKey: values.SUPABASE_SERVICE_ROLE_KEY,
    voyageApiKey: values.VOYAGE_API_KEY,
    anthropicApiKey: values.ANTHROPIC_API_KEY,
    port: values.PORT,
    agentModel: env.AGENT_MODEL?.trim() || DEFAULT_AGENT_MODEL,
    includeUsage: env.EVAL_INCLUDE_USAGE === "1",
    production: env.NODE_ENV === "production",
  };
}
