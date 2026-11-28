import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { recommendationSchema } from "./recommendation-response.js";

/**
 * Cheapest current model. The AGENT_MODEL environment variable (read in src/config.ts)
 * overrides it for evaluation runs, for example to compare a Sonnet model; production
 * leaves it unset.
 */
export const DEFAULT_AGENT_MODEL = "claude-haiku-5-5";

/**
 * Hard per-request bounds. They cap the worst-case cost of a single request
 * and keep client-held conversation state small.
 */
export const AGENT_LIMITS = {
  maxModelCalls: 4,
  maxSearches: 2,
  maxClarifications: 1,
  maxTurns: 3,
  maxTokensPerCall: 4_096,
} as const;

export const searchToolsInputSchema = z.object({
  query: z.string().trim().min(3).max(300),
});

export const askClarifyingQuestionInputSchema = z.object({
  question: z.string().trim().min(1).max(200).endsWith("?"),
  choices: z.array(z.string().trim().min(1).max(60)).min(2).max(5).optional(),
});

export const submitRecommendationInputSchema = recommendationSchema;

const toolInputSchemas = {
  search_tools: searchToolsInputSchema,
  ask_clarifying_question: askClarifyingQuestionInputSchema,
  submit_recommendation: submitRecommendationInputSchema,
} as const;

export type AgentToolName = keyof typeof toolInputSchemas;

/** A validated tool call: each tool's name with the input its schema produces. */
export type ToolCall = {
  [Name in AgentToolName]: { name: Name; input: z.infer<(typeof toolInputSchemas)[Name]> };
}[AgentToolName];

export class ToolCallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolCallError";
  }
}

/**
 * The only gate between a model tool call and our code: unknown names and
 * invalid inputs are rejected before anything runs.
 */
export function parseToolCall(name: string, input: unknown): ToolCall {
  if (!Object.hasOwn(toolInputSchemas, name)) {
    throw new ToolCallError(
      `Unknown tool: ${name}. Available tools: ${Object.keys(toolInputSchemas).join(", ")}.`
    );
  }

  const toolName = name as AgentToolName;
  const parsed = toolInputSchemas[toolName].safeParse(input);

  if (!parsed.success) {
    // A field with the wrong type gets one issue: Zod 4 also runs that field's length
    // checks on the wrong value, which would only confuse the model.
    const wrongType = new Set(
      parsed.error.issues.filter((i) => i.code === "invalid_type").map((i) => i.path.join("."))
    );
    const issues = parsed.error.issues
      .filter((issue) => issue.code === "invalid_type" || !wrongType.has(issue.path.join(".")))
      .map((issue) => `${issue.path.join(".") || "input"}: ${issueText(issue, input)}`)
      .join("; ");
    throw new ToolCallError(`Invalid input for ${toolName}: ${issues}`);
  }

  return { name: toolName, input: parsed.data } as ToolCall;
}

/** The JSON type name of a value, as the messages below use it. */
function typeName(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function valueAt(input: unknown, path: PropertyKey[]): unknown {
  return path.reduce<unknown>(
    (value, key) =>
      typeof value === "object" && value !== null
        ? (value as Record<PropertyKey, unknown>)[key]
        : undefined,
    input
  );
}

/**
 * The text the model reads for one invalid field. It is built here from the issue's code
 * and limits rather than taken from Zod, whose default wording changes between major
 * versions; tests/tool-errors.test.ts pins every message. Handles both the Zod 3 and
 * Zod 4 issue shapes.
 */
type Issue = { code: string; path: PropertyKey[]; message: string };

function issueText(issue: Issue, input: unknown): string {
  const i = issue as Issue & Record<string, unknown>;
  const kind = i.origin ?? i.type;
  const unit = kind === "array" ? "element(s)" : "character(s)";
  const noun = kind === "array" ? "Array" : "String";

  switch (i.code) {
    case "invalid_type": {
      const received = valueAt(input, i.path);
      return received === undefined
        ? "Required"
        : `Expected ${String(i.expected)}, received ${typeName(received)}`;
    }
    case "too_small":
      return `${noun} must contain at least ${String(i.minimum)} ${unit}`;
    case "too_big":
      return `${noun} must contain at most ${String(i.maximum)} ${unit}`;
    case "invalid_format": // Zod 4
      if (i.format === "ends_with") return `Invalid input: must end with "${String(i.suffix)}"`;
      return i.message;
    default:
      return i.message;
  }
}

/** Sent to the API in this fixed order so the request prefix stays cacheable. */
export const AGENT_TOOLS: Anthropic.Tool[] = [
  {
    name: "search_tools",
    description:
      "Search Dascet's catalogue of Canadian financial products by meaning. " +
      "Returns up to five candidate products with their IDs, names, and details. " +
      "Call this before submit_recommendation.",
    input_schema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          minLength: 3,
          maxLength: 300,
          description: "The user's financial need described in plain words.",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "ask_clarifying_question",
    description:
      "Ask the user one short question when no financial goal or product type can be " +
      "identified from their messages. Ends the run and waits for the user's answer.",
    input_schema: {
      type: "object",
      properties: {
        question: {
          type: "string",
          minLength: 1,
          maxLength: 200,
          description: "One question about one thing, ending with a question mark.",
        },
        choices: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 60 },
          minItems: 2,
          maxItems: 5,
          description: "Optional short answer choices when the answer is one of a few categories.",
        },
      },
      required: ["question"],
      additionalProperties: false,
    },
  },
  {
    name: "submit_recommendation",
    description:
      "Return the final recommendation using only products returned by search_tools in " +
      "this conversation. Ends the run.",
    input_schema: {
      type: "object",
      properties: {
        tools: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "Product ID copied exactly from search results." },
              name: {
                type: "string",
                description: "Product name copied exactly from search results.",
              },
              why: {
                type: "string",
                description:
                  "One or two sentences explaining what this product does and how it relates to " +
                  "the user's request, in neutral words. Never call a product or action best, " +
                  "great, ideal, perfect, a fit, or worth exploring.",
              },
            },
            required: ["id", "name", "why"],
            additionalProperties: false,
          },
        },
        explanation: {
          type: "string",
          description:
            "Two or three sentences acknowledging the user's situation and saying the user can " +
            "compare these products and decide, without ranking them or giving financial advice. " +
            "The app may show the products in any order or position, so refer to them as " +
            '"these products" or by name, never by position ("below", "above", "following", ' +
            '"first"). Never call a product or action best, great, ideal, perfect, a fit, or ' +
            "worth exploring. Do not praise the user or their plan (for example, \"it's great " +
            'that…").',
        },
      },
      required: ["tools", "explanation"],
      additionalProperties: false,
    },
  },
];
