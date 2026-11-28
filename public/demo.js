// @ts-check
/**
 * The demo page's logic, kept free of the DOM so tests/demo.test.ts can run it in Node.
 * public/app.js wires it to the page.
 */

/** The API's limit for one user message (src/lib/agent.ts). */
export const MAX_MESSAGE_LENGTH = 2_000;

/** The API's limit for a whole conversation: user, clarifying question, user. */
export const MAX_TURNS = 3;

/** When the loading message changes to say the run is taking longer than usual. */
export const SLOW_AFTER_MS = 10_000;

/** "Help me with my money." is eval case amb-01, which returns a clarifying question. */
export const EXAMPLE_PROMPTS = ["I want to start investing", "Help me with my money."];

export const LOADING_MESSAGE = "Searching the catalogue…";
export const SLOW_MESSAGE = "Still working, this one is taking longer than usual…";

/** @typedef {{ role: "user" | "assistant"; content: string }} Turn */

/**
 * The turns to send for a new user message. A finished conversation (a recommendation,
 * or no room for another exchange) starts over with just this message.
 *
 * @param {Turn[]} turns
 * @param {string} message
 * @param {boolean} finished
 * @returns {Turn[]}
 */
export function turnsWithMessage(turns, message, finished) {
  const content = message.trim();
  if (finished || turns.length + 1 > MAX_TURNS) return [{ role: "user", content }];
  return [...turns, { role: "user", content }];
}

/**
 * The turns after the agent asks a clarifying question: the question is sent back as the
 * assistant turn, exactly as received, with the user's answer.
 *
 * @param {Turn[]} turns
 * @param {string} question
 * @returns {Turn[]}
 */
export function turnsWithClarification(turns, question) {
  return [...turns, { role: "assistant", content: question }];
}

/**
 * A catalogue ID shortened for display: the first 8 characters of a UUID, like a short
 * git hash. The page keeps the full ID in the label's tooltip.
 *
 * @param {string} id
 * @returns {string}
 */
export function shortId(id) {
  return id.length > 8 ? id.slice(0, 8) : id;
}

/**
 * Seconds from a Retry-After header, or undefined if it is missing or not a number.
 *
 * @param {string | null} header
 * @returns {number | undefined}
 */
export function retryAfterSeconds(header) {
  if (header === null || header.trim() === "") return undefined;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

/**
 * A friendly message for a failed request. Both rate limits return the same 429, so the
 * Retry-After header tells them apart: up to a minute is the per-visitor limit, longer is
 * the demo's daily cap.
 *
 * @param {number | undefined} status undefined when the request never reached the server
 * @param {number | undefined} [retryAfter] seconds, from Retry-After
 * @returns {string}
 */
export function errorMessage(status, retryAfter) {
  switch (status) {
    case undefined:
      return "Couldn't reach the demo. Check your connection and try again.";
    case 429:
      return retryAfter !== undefined && retryAfter > 60
        ? "The demo has reached its daily limit. Try again tomorrow."
        : "That's a lot of questions in a short time. Wait a minute and try again.";
    case 413:
      return `That message is too long. Keep it under ${MAX_MESSAGE_LENGTH.toLocaleString("en-CA")} characters.`;
    case 400:
      return "The demo couldn't accept that message. Try rephrasing it.";
    case 504:
      return "That took too long. Try again; it usually works the second time.";
    case 502:
      return "The demo couldn't get an answer just now. Try again in a moment.";
    default:
      return "Something went wrong. Try again in a moment.";
  }
}

/**
 * Checks a successful response body has one of the two shapes the API documents.
 *
 * @param {unknown} body
 * @returns {body is { type: "recommendation"; tools: { id: string; name: string; why: string }[]; explanation: string } | { type: "clarification"; question: string; choices?: string[] }}
 */
export function isAgentResponse(body) {
  if (typeof body !== "object" || body === null) return false;
  const value = /** @type {Record<string, unknown>} */ (body);
  if (value.type === "clarification") {
    return (
      typeof value.question === "string" &&
      (value.choices === undefined ||
        (Array.isArray(value.choices) && value.choices.every((c) => typeof c === "string")))
    );
  }
  if (value.type === "recommendation") {
    return (
      typeof value.explanation === "string" &&
      Array.isArray(value.tools) &&
      value.tools.every(
        (tool) =>
          typeof tool === "object" &&
          tool !== null &&
          ["id", "name", "why"].every((key) => typeof tool[key] === "string")
      )
    );
  }
  return false;
}
