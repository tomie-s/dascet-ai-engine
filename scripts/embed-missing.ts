/**
 * Embeds approved catalogue products that have no stored embedding (paid Voyage AI calls).
 * Run it after a catalogue migration that adds products or clears embeddings:
 *
 *     npm run embed:missing
 *
 * Products that already have an embedding are left alone, so a re-run only retries what
 * failed. Exits with code 1 if any product was not embedded and stored.
 */
import "dotenv/config";
import { VoyageAIClient } from "voyageai";
import { supabaseFromEnv } from "../src/lib/supabase.js";
import { exitCode, refreshEmbeddings, summaryLines, type Tool } from "./embed-refresh.js";

const supabase = supabaseFromEnv();

const voyage = new VoyageAIClient({ apiKey: process.env.VOYAGE_API_KEY });

try {
  const summary = await refreshEmbeddings({
    async fetchMissing() {
      const { data, error } = await supabase
        .from("financial_tools")
        .select(
          "id, name, tagline, description, category, target_situations, key_features, experience_level, pricing_model, pricing_plain, canadian_available"
        )
        .eq("status", "approved")
        .is("embedding", null);
      if (error) throw new Error(`Failed to fetch products: ${error.message}`);
      return (data ?? []) as Tool[];
    },
    async embed(texts) {
      const response = await voyage.embed(
        { model: "voyage-3-lite", input: texts, inputType: "document" },
        // Retries are counted and paced by refreshEmbeddings instead.
        { maxRetries: 0 }
      );
      return response.data;
    },
    async update(id, embedding) {
      const { error } = await supabase.from("financial_tools").update({ embedding }).eq("id", id);
      if (error) throw new Error(error.message);
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (line) => console.log(line),
  });

  console.log(`\n--- Summary ---\n${summaryLines(summary).join("\n")}`);
  process.exitCode = exitCode(summary);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
