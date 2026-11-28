/**
 * Error categories and the one formatter used for error logs. Provider SDK errors can
 * carry response bodies, request objects, and headers in their message and properties,
 * and those can contain user text or credentials, so logs only ever get the allowlisted
 * fields built here: never a message, body, header, or full stack.
 */

export const UNEXPECTED_ERROR_MESSAGE = "Something went wrong.";

export type Provider = "anthropic" | "voyage" | "supabase";

/** A call to Claude, Voyage AI, or Supabase failed. The original error is kept as `cause`. */
export class ProviderError extends Error {
  constructor(
    readonly provider: Provider,
    cause: unknown
  ) {
    super(`The ${provider} request failed`, { cause });
    this.name = "ProviderError";
  }
}

/** Wraps any failure of `call` as a ProviderError for `provider`. */
export async function callProvider<T>(provider: Provider, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw error instanceof ProviderError ? error : new ProviderError(provider, error);
  }
}

export type LogFields = Record<string, string | number>;

const NAME = /^[A-Za-z][\w.]{0,63}$/;
const ERROR_TYPE = /^[a-z][a-z_]{0,63}$/;
const REQUEST_ID = /^[\w-]{1,128}$/;
const ERROR_CODE = /^[A-Za-z0-9_]{1,16}$/;

function field(value: unknown, pattern: RegExp): string | undefined {
  return typeof value === "string" && pattern.test(value) ? value : undefined;
}

function property(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** The error's class ("APIError", "TypeError"), or its type for a thrown non-error. */
function errorClass(value: unknown): string {
  if (!(value instanceof Error)) return typeof value;
  const className = field(value.constructor?.name, NAME);
  return className && className !== "Error" ? className : (field(value.name, NAME) ?? "Error");
}

/** The first "at ..." line of a stack: where the error was thrown, without its message. */
function location(error: unknown): string | undefined {
  const stack = property(error, "stack");
  if (typeof stack !== "string") return undefined;
  const frame = stack.split("\n").find((line) => /^\s+at /.test(line));
  return frame?.trim().slice(3, 203);
}

/**
 * Diagnostic fields that are safe to log for any error. For a ProviderError: the provider,
 * the error class, its HTTP status, the provider's short error type (such as
 * "overloaded_error"), a request ID, and a database error code. For anything else: the
 * error class and where it was thrown.
 */
export function errorLogFields(error: unknown): LogFields {
  const fields: LogFields = {};
  const root = error instanceof ProviderError ? error.cause : error;
  if (error instanceof ProviderError) fields.provider = error.provider;

  fields.error = errorClass(root);

  const status = property(root, "status") ?? property(root, "statusCode");
  if (typeof status === "number" && Number.isInteger(status)) fields.status = status;

  // Anthropic: error.error.error.type, for example "overloaded_error".
  const type = field(property(property(property(root, "error"), "error"), "type"), ERROR_TYPE);
  if (type) fields.type = type;

  const requestId = field(property(root, "requestID"), REQUEST_ID);
  if (requestId) fields.requestId = requestId;

  const code = field(property(root, "code"), ERROR_CODE);
  if (code) fields.code = code;

  if (!(error instanceof ProviderError)) {
    const where = location(root);
    if (where) fields.at = where;
  }
  return fields;
}
