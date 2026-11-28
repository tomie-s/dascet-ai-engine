/**
 * Embedding refresh for approved catalogue products with no stored embedding. The providers
 * are passed in, so tests run it against fakes; scripts/embed-missing.ts wires the real
 * Voyage AI and Supabase clients.
 */

export const EMBEDDING_DIMENSION = 512;
export const BATCH_SIZE = 10;
/** Voyage AI's free tier allows 3 requests a minute; every request, failed or not, waits this long. */
export const BATCH_PAUSE_MS = 21_000;
/** Attempts per batch, including the first. The Voyage client's own retries are turned off. */
export const MAX_ATTEMPTS = 3;

export type Tool = {
  id: string;
  name: string;
  tagline: string;
  description: string | null;
  category: string[];
  target_situations: string[];
  key_features: string[];
  experience_level: string | null;
  pricing_model: string | null;
  pricing_plain: string | null;
  canadian_available: boolean;
};

/** One item of a Voyage AI embed response. */
export type EmbeddingItem = { index?: number; embedding?: number[] };

export type RefreshDeps = {
  /** Approved products with no stored embedding. */
  fetchMissing: () => Promise<Tool[]>;
  embed: (texts: string[]) => Promise<EmbeddingItem[] | undefined>;
  /** Stores one product's embedding; throws if the update fails. */
  update: (id: string, embedding: number[]) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
};

export type RefreshSummary = {
  found: number;
  embedded: number;
  failed: { name: string; reason: string }[];
};

export function buildToolText(tool: Tool): string {
  const lines: string[] = [`Name: ${tool.name}`, `Tagline: ${tool.tagline}`];

  if (tool.description) lines.push(`Description: ${tool.description}`);

  if (Array.isArray(tool.category) && tool.category.length > 0) {
    lines.push(`Category: ${tool.category.join(", ")}`);
  }

  if (Array.isArray(tool.target_situations) && tool.target_situations.length > 0) {
    lines.push(`Best for: ${tool.target_situations.join(", ")}`);
  }

  if (Array.isArray(tool.key_features) && tool.key_features.length > 0) {
    lines.push(`Key features: ${tool.key_features.join(", ")}`);
  }

  if (tool.experience_level) {
    lines.push(`Experience level: ${tool.experience_level}`);
  }

  if (tool.pricing_plain) {
    lines.push(`Pricing: ${tool.pricing_plain}`);
  } else if (tool.pricing_model) {
    lines.push(`Pricing model: ${tool.pricing_model}`);
  }

  lines.push(`Available in Canada: ${tool.canadian_available ? "Yes" : "No"}`);

  return lines.join("\n");
}

/**
 * The vectors in input order, placed by each item's `index` rather than its position in the
 * response. Throws unless there is exactly one finite, 512-number vector for every input.
 */
export function orderedVectors(items: EmbeddingItem[] | undefined, count: number): number[][] {
  if (!Array.isArray(items) || items.length !== count) {
    throw new Error(`expected ${count} embeddings, got ${Array.isArray(items) ? items.length : 0}`);
  }

  const vectors: (number[] | undefined)[] = new Array(count);
  for (const item of items) {
    const { index, embedding } = item ?? {};
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= count) {
      throw new Error(`embedding index ${String(index)} is outside 0 to ${count - 1}`);
    }
    if (vectors[index]) throw new Error(`embedding index ${index} appears twice`);
    if (!Array.isArray(embedding) || embedding.length !== EMBEDDING_DIMENSION) {
      throw new Error(
        `embedding ${index} has ${Array.isArray(embedding) ? embedding.length : 0} numbers, expected ${EMBEDDING_DIMENSION}`
      );
    }
    if (!embedding.every((value) => typeof value === "number" && Number.isFinite(value))) {
      throw new Error(`embedding ${index} contains a value that is not a finite number`);
    }
    vectors[index] = embedding;
  }
  return vectors as number[][];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function embedBatch(texts: string[], deps: RefreshDeps, label: string): Promise<number[][]> {
  for (let attempt = 1; ; attempt++) {
    try {
      return orderedVectors(await deps.embed(texts), texts.length);
    } catch (error) {
      deps.log(`${label} attempt ${attempt} of ${MAX_ATTEMPTS} failed: ${errorMessage(error)}`);
      if (attempt === MAX_ATTEMPTS) throw error;
      await deps.sleep(BATCH_PAUSE_MS * attempt);
    }
  }
}

/** Embeds and stores every approved product missing an embedding, one batch at a time. */
export async function refreshEmbeddings(deps: RefreshDeps): Promise<RefreshSummary> {
  const tools = await deps.fetchMissing();
  const summary: RefreshSummary = { found: tools.length, embedded: 0, failed: [] };

  for (let start = 0; start < tools.length; start += BATCH_SIZE) {
    const batch = tools.slice(start, start + BATCH_SIZE);
    const label = `Batch ${start / BATCH_SIZE + 1} (products ${start + 1} to ${start + batch.length})`;

    let vectors: number[][] | undefined;
    try {
      vectors = await embedBatch(batch.map(buildToolText), deps, label);
    } catch (error) {
      const reason = `embedding failed: ${errorMessage(error)}`;
      summary.failed.push(...batch.map((tool) => ({ name: tool.name, reason })));
    }

    if (vectors) {
      for (const [i, tool] of batch.entries()) {
        try {
          await deps.update(tool.id, vectors[i]);
          summary.embedded++;
        } catch (error) {
          summary.failed.push({ name: tool.name, reason: `update failed: ${errorMessage(error)}` });
        }
      }
      deps.log(`${label} embedded`);
    }

    if (start + BATCH_SIZE < tools.length) await deps.sleep(BATCH_PAUSE_MS);
  }

  return summary;
}

/** The script's exit code: 1 if any product was not embedded and stored. */
export function exitCode(summary: RefreshSummary): number {
  return summary.failed.length > 0 ? 1 : 0;
}

export function summaryLines(summary: RefreshSummary): string[] {
  if (summary.found === 0) return ["No approved products are missing an embedding."];
  const lines = [
    `Found ${summary.found} products missing an embedding.`,
    `Embedded and stored: ${summary.embedded}`,
    `Failed: ${summary.failed.length}`,
    ...summary.failed.map((failure) => `  ${failure.name}: ${failure.reason}`),
  ];
  if (summary.failed.length > 0) {
    lines.push(
      "Re-run the script to retry; it only processes products still missing an embedding."
    );
  }
  return lines;
}
