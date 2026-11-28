import assert from "node:assert/strict";
import test from "node:test";
import { ConfigError, loadConfig } from "../src/config.js";

const validEnv = {
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
  VOYAGE_API_KEY: "test-voyage-key",
  ANTHROPIC_API_KEY: "test-anthropic-key",
};

function configIssues(env: NodeJS.ProcessEnv): string[] {
  try {
    loadConfig(env);
  } catch (error) {
    assert.ok(error instanceof ConfigError);
    return error.issues;
  }
  assert.fail("Expected loadConfig to throw a ConfigError");
}

test("valid environment loads with default port", () => {
  assert.deepEqual(loadConfig(validEnv), {
    supabaseUrl: validEnv.SUPABASE_URL,
    supabaseServiceRoleKey: validEnv.SUPABASE_SERVICE_ROLE_KEY,
    voyageApiKey: validEnv.VOYAGE_API_KEY,
    anthropicApiKey: validEnv.ANTHROPIC_API_KEY,
    port: 3000,
    agentModel: "claude-haiku-5-5",
    includeUsage: false,
    production: false,
  });
});

test("the model override, usage flag, and production flag come from the environment", () => {
  const config = loadConfig({
    ...validEnv,
    AGENT_MODEL: " claude-sonnet-5-5 ",
    EVAL_INCLUDE_USAGE: "1",
  });
  assert.equal(config.agentModel, "claude-sonnet-5-5");
  assert.equal(config.includeUsage, true);
  assert.equal(loadConfig({ ...validEnv, NODE_ENV: "production" }).production, true);
  assert.equal(loadConfig({ ...validEnv, AGENT_MODEL: "  " }).agentModel, "claude-haiku-5-5");
});

test("explicit port is used", () => {
  assert.equal(loadConfig({ ...validEnv, PORT: "8080" }).port, 8080);
});

test("empty environment reports every required variable", () => {
  assert.deepEqual(configIssues({}), [
    "SUPABASE_URL is required",
    "SUPABASE_SERVICE_ROLE_KEY is required",
    "VOYAGE_API_KEY is required",
    "ANTHROPIC_API_KEY is required",
  ]);
});

test("blank values count as missing", () => {
  assert.deepEqual(configIssues({ ...validEnv, VOYAGE_API_KEY: "   " }), [
    "VOYAGE_API_KEY is required",
  ]);
});

for (const port of ["abc", "0", "70000", "80.5"]) {
  test(`rejects PORT=${port}`, () => {
    const issues = configIssues({ ...validEnv, PORT: port });
    assert.equal(issues.length, 1);
    assert.match(issues[0], /^PORT is invalid/);
  });
}

test("rejects a malformed SUPABASE_URL", () => {
  const issues = configIssues({ ...validEnv, SUPABASE_URL: "not-a-url" });
  assert.equal(issues.length, 1);
  assert.match(issues[0], /^SUPABASE_URL is invalid/);
});

test("refuses EVAL_INCLUDE_USAGE in production", () => {
  assert.deepEqual(configIssues({ ...validEnv, NODE_ENV: "production", EVAL_INCLUDE_USAGE: "1" }), [
    "EVAL_INCLUDE_USAGE must not be set in production",
  ]);
});

test("reports EVAL_INCLUDE_USAGE alongside other problems", () => {
  assert.deepEqual(configIssues({ NODE_ENV: "production", EVAL_INCLUDE_USAGE: "1" }), [
    "SUPABASE_URL is required",
    "SUPABASE_SERVICE_ROLE_KEY is required",
    "VOYAGE_API_KEY is required",
    "ANTHROPIC_API_KEY is required",
    "EVAL_INCLUDE_USAGE must not be set in production",
  ]);
});

test("allows EVAL_INCLUDE_USAGE outside production", () => {
  assert.doesNotThrow(() => loadConfig({ ...validEnv, EVAL_INCLUDE_USAGE: "1" }));
});

test("error message never includes secret values", () => {
  const secret = "sk-sentinel-should-not-leak";
  assert.throws(
    () => loadConfig({ ...validEnv, ANTHROPIC_API_KEY: secret, SUPABASE_URL: secret, PORT: "abc" }),
    (error) => {
      assert.ok(error instanceof ConfigError);
      assert.equal(error.issues.length, 2);
      assert.ok(!error.message.includes(secret));
      return true;
    }
  );
});
