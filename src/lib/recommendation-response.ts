import { z } from "zod";

export const recommendationSchema = z.object({
  tools: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        why: z.string().trim().min(1),
      })
    )
    .min(1),
  explanation: z.string().trim().min(1),
});

type RecommendationCandidate = {
  id: string;
  name: string;
  canadian_available?: boolean;
};

export type Recommendation = z.infer<typeof recommendationSchema>;

/** Used only by the historical single-shot baseline in experiments/05-single-shot-baseline.ts. */
export function parseModelResponse(
  rawText: string,
  candidates: RecommendationCandidate[]
): Recommendation {
  const cleaned = rawText
    .replace(/^```json\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  return validateRecommendation(recommendationSchema.parse(JSON.parse(cleaned)), candidates);
}

/**
 * Rejects products outside the candidate list, renamed products, and duplicates. When any
 * candidate is available in Canada, products unavailable in Canada are rejected too: the
 * Canada-only rule applies to every search's results together, not to each search alone.
 */
export function validateRecommendation(
  recommendation: Recommendation,
  candidates: RecommendationCandidate[]
): Recommendation {
  const candidatesById = new Map(candidates.map((tool) => [tool.id, tool]));

  for (const result of recommendation.tools) {
    const candidate = candidatesById.get(result.id);
    if (!candidate || candidate.name !== result.name) {
      throw new Error("The model returned a product outside the candidate list");
    }
  }

  const uniqueIds = new Set(recommendation.tools.map((tool) => tool.id));
  if (uniqueIds.size !== recommendation.tools.length) {
    throw new Error("The model returned the same product more than once");
  }

  const canadianAvailable = candidates.some((tool) => tool.canadian_available === true);
  if (
    canadianAvailable &&
    recommendation.tools.some((tool) => candidatesById.get(tool.id)?.canadian_available !== true)
  ) {
    throw new Error(
      "The model returned a product unavailable in Canada when the search results include Canadian products"
    );
  }

  return recommendation;
}
