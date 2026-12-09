import { DEFAULT_JUDGE_MODEL, JUDGE_MODELS, isValidGatewayModel } from "./judge-models";
import type { JudgeLabel, PaperJudgement } from "./types";

export { DEFAULT_JUDGE_MODEL, JUDGE_MODELS, isValidGatewayModel };

const TIMEOUT_MS = 60_000;
const MAX_ABSTRACT_CHARS = 4_000;
const MAX_FULLTEXT_CHARS = 24_000;
const DEFAULT_CONCURRENCY = 6;

/** Normalized relevance gain weights for the 0–4 Needs-Met scale. */
export const RELEVANCE_GAIN: Record<0 | 1 | 2 | 3 | 4, number> = {
  4: 1.0,
  3: 0.667,
  2: 0.117,
  1: 0.0,
  0: 0.0,
};

/** Ratings >= 3 (HM or FullyM) count as relevant matches for precision/recall/F1 and relevant-only latency. */
export const RELEVANT_MIN_RATING = 3;

export const RATING_LABELS: Record<0 | 1 | 2 | 3 | 4, JudgeLabel> = {
  0: "FailsM",
  1: "FailsM",
  2: "SM",
  3: "HM",
  4: "FullyM",
};

export interface JudgeConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

export interface JudgeInput {
  paper: string;
  title: string | null;
  abstract: string | null;
  fullText?: string | null;
  publishedAt: number | null;
}

const VERCEL_AI_GATEWAY_URL = "https://ai-gateway.vercel.sh/v1";
const OPENAI_DEFAULT_URL = "https://api.openai.com/v1";

/**
 * Resolves an OpenAI-compatible judge configuration from environment variables:
 *  - `OPENAI_API_KEY` (+ optional `OPENAI_BASE_URL` and `JUDGE_MODEL`)
 *  - or `AI_GATEWAY_API_KEY` (Vercel AI Gateway, `provider/model`)
 */
export function getJudgeConfig(modelOverride?: string | null): JudgeConfig | null {
  const openaiKey = process.env.OPENAI_API_KEY?.trim();
  if (openaiKey) {
    const baseUrl = (process.env.OPENAI_BASE_URL?.trim() || OPENAI_DEFAULT_URL).replace(/\/$/, "");
    const model = modelOverride?.trim() || process.env.JUDGE_MODEL?.trim() || "gpt-4.1-mini";
    return { apiKey: openaiKey, baseUrl, model };
  }
  const gatewayKey = process.env.AI_GATEWAY_API_KEY?.trim();
  if (gatewayKey) {
    const candidate = modelOverride?.trim() || process.env.JUDGE_MODEL?.trim() || DEFAULT_JUDGE_MODEL;
    const model = isValidGatewayModel(candidate) ? candidate : DEFAULT_JUDGE_MODEL;
    return { apiKey: gatewayKey, baseUrl: VERCEL_AI_GATEWAY_URL, model };
  }
  return null;
}

export const JUDGE_SYSTEM_PROMPT = `You are a blind, impartial relevance judge evaluating whether an academic paper satisfies a user's standing monitor query, using a 0–4 Needs-Met relevance scale.

You are NOT told which monitor provider returned this paper. Judge strictly from the paper's title, abstract, and full paper content (when provided) against the monitor query.

## MAIN vs AUX Criteria (Critical)
Before scoring, split the monitor query into:
- **MAIN criteria**: The core objective of the alert (what the paper must actually present or investigate).
- **AUX criteria**: Illustrative examples ("such as ...", "e.g. ...", "for example ..."), optional preferences ("especially when ...", "ideally ..."), or bonus details phrased as preferences rather than hard requirements.
Missing an AUX preference or an illustrative example MUST NEVER drop a paper below 3 (HM) if it clearly satisfies the MAIN criteria.

## Rating Scale (0–4)
- 4 (FullyM): Directly and substantially satisfies all MAIN criteria AND matches key AUX preferences. Unambiguously a target paper the user asked to be alerted about.
- 3 (HM): Clearly relevant; satisfies the MAIN objective and core criteria of the monitor query, even if it uses a different specific method than the illustrative examples or omits optional AUX details.
- 2 (SM): Partially relevant or tangential; touches the broad domain/topic but misses a core MAIN criterion (e.g. wrong modality/domain, or only mentions the topic in passing).
- 1 (FailsM): Marginally related; shares superficial keywords or a distant domain without addressing the query's actual objective.
- 0 (FailsM): Off-topic or unrelated to the monitor query.

## Evaluation Rules
- Judge ideas, not literal keywords: equivalent scientific terminology and domain-standard datasets, assays, or benchmarks satisfy the corresponding concept even if the abstract does not repeat the query's exact wording.
- Examples implied by the query ("such as X, Y, or Z") are illustrative, not mandatory: any equivalent method that achieves the MAIN objective satisfies the criterion.
- If the paper only mentions the queried concept in passing as background or future work rather than presenting/evaluating it, cap at 2 (SM) or lower.
- If the abstract is missing, judge conservatively from the title alone and note the missing abstract in your reasoning.
- Rating and label must always match: 0=FailsM, 1=FailsM, 2=SM, 3=HM, 4=FullyM.

## Output Format
Respond with ONLY a single JSON object (no markdown fences, no extra commentary):
{
  "topic_match": "pass" | "fail",
  "criteria_match": "pass" | "partial" | "fail",
  "rating": 0 | 1 | 2 | 3 | 4,
  "label": "FailsM" | "SM" | "HM" | "FullyM",
  "reasoning": "2-3 concise sentences citing specific evidence from the paper's title/abstract explaining why it passed or failed the query's MAIN/AUX criteria."
}`;

export function buildJudgeUserPrompt(query: string, input: JudgeInput): string {
  let abstract = input.abstract?.trim() || "";
  if (abstract.length > MAX_ABSTRACT_CHARS) {
    const tail = abstract.slice(MAX_ABSTRACT_CHARS);
    abstract = `${abstract.slice(0, MAX_ABSTRACT_CHARS)}\n... (${tail.length} more characters truncated)`;
  }
  let body = input.fullText?.trim() || "";
  if (body.length > MAX_FULLTEXT_CHARS) {
    const tail = body.slice(MAX_FULLTEXT_CHARS);
    body = `${body.slice(0, MAX_FULLTEXT_CHARS)}\n... (${tail.length} more characters truncated)`;
  }
  const pub = input.publishedAt ? new Date(input.publishedAt).toISOString() : "unknown";
  const lines = [
    `Monitor query: ${query}`,
    ``,
    `Paper ID: ${input.paper}`,
    `Published/Announced: ${pub}`,
    `Title: ${input.title || "(no title)"}`,
    `Abstract: ${abstract || "(abstract unavailable)"}`,
  ];
  if (body) {
    lines.push(``, `Full Paper Content:`, body);
  }
  return lines.join("\n");
}

const PARSE_RETRY_SUFFIX =
  '\n\nYour previous reply could not be parsed. Respond with ONLY valid JSON containing keys: topic_match ("pass"|"fail"), criteria_match ("pass"|"partial"|"fail"), rating (integer 0-4), label ("FailsM"|"SM"|"HM"|"FullyM"), reasoning (string).';

export interface ParsedJudgeReply {
  rating: 0 | 1 | 2 | 3 | 4;
  label: JudgeLabel;
  topicMatch: "pass" | "fail";
  criteriaMatch: "pass" | "partial" | "fail";
  reasoning: string;
}

/** Extracts and validates a structured judgement from an LLM response (tolerant of markdown code fences). */
export function parseJudgeReply(raw: string): ParsedJudgeReply | null {
  const cleaned = raw.trim();
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fence ? fence[1] : cleaned).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }

  const rawRating = Number(parsed.rating);
  if (!Number.isInteger(rawRating) || rawRating < 0 || rawRating > 4) return null;
  const rating = rawRating as 0 | 1 | 2 | 3 | 4;
  const label = RATING_LABELS[rating];

  const topicRaw = String(parsed.topic_match ?? "").toLowerCase();
  const topicMatch: "pass" | "fail" = topicRaw === "pass" || topicRaw === "fail" ? topicRaw : rating >= 2 ? "pass" : "fail";

  const critRaw = String(parsed.criteria_match ?? "").toLowerCase();
  const criteriaMatch: "pass" | "partial" | "fail" =
    critRaw === "pass" || critRaw === "partial" || critRaw === "fail"
      ? critRaw
      : rating >= 3
        ? "pass"
        : rating === 2
          ? "partial"
          : "fail";

  const reasoning = typeof parsed.reasoning === "string" ? parsed.reasoning.replace(/\s+/g, " ").trim() : "";
  if (!reasoning) return null;

  return { rating, label, topicMatch, criteriaMatch, reasoning };
}

async function callChatCompletion(config: JudgeConfig, system: string, user: string): Promise<string> {
  const url = `${config.baseUrl}/chat/completions`;
  let lastError = "Judge request failed";

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: config.model,
          max_tokens: 1600,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        }),
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

      if (res.status === 429 || res.status >= 500) {
        lastError = `Judge API answered ${res.status}`;
        await new Promise((r) => setTimeout(r, 800 * 2 ** attempt));
        continue;
      }

      const raw = await res.text();
      if (!res.ok) throw new Error(`Judge API answered ${res.status}: ${raw.slice(0, 200)}`);
      const body = JSON.parse(raw) as { choices?: { message?: { content?: string | { text?: string }[] } }[] };
      const content = body.choices?.[0]?.message?.content;
      if (typeof content === "string") return content;
      if (Array.isArray(content)) return content.map((p) => p?.text ?? "").join("");
      throw new Error("Judge API returned an empty reply");
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
      if (attempt < 2 && /timeout|abort|network|fetch/i.test(lastError)) {
        await new Promise((r) => setTimeout(r, 800 * 2 ** attempt));
        continue;
      }
      throw new Error(lastError);
    }
  }
  throw new Error(lastError);
}

export async function judgePaper(
  benchmarkId: string,
  query: string,
  input: JudgeInput,
  config: JudgeConfig,
  now = Date.now(),
): Promise<PaperJudgement> {
  const userPrompt = buildJudgeUserPrompt(query, input);
  let reply = await callChatCompletion(config, JUDGE_SYSTEM_PROMPT, userPrompt);
  let parsed = parseJudgeReply(reply);
  if (!parsed) {
    reply = await callChatCompletion(config, JUDGE_SYSTEM_PROMPT, userPrompt + PARSE_RETRY_SUFFIX);
    parsed = parseJudgeReply(reply);
  }
  if (!parsed) throw new Error(`Could not parse judge output for ${input.paper}`);

  return {
    benchmarkId,
    paper: input.paper,
    rating: parsed.rating,
    label: parsed.label,
    topicMatch: parsed.topicMatch,
    criteriaMatch: parsed.criteriaMatch,
    reasoning: parsed.reasoning,
    model: config.model,
    judgedAt: now,
  };
}

export async function judgePapers(
  benchmarkId: string,
  query: string,
  inputs: JudgeInput[],
  config: JudgeConfig,
  concurrency = DEFAULT_CONCURRENCY,
): Promise<{ judgements: PaperJudgement[]; errors: { paper: string; error: string }[] }> {
  const judgements: PaperJudgement[] = [];
  const errors: { paper: string; error: string }[] = [];
  let cursor = 0;

  const workers = Array.from({ length: Math.min(concurrency, inputs.length) }, async () => {
    while (cursor < inputs.length) {
      const item = inputs[cursor++];
      try {
        judgements.push(await judgePaper(benchmarkId, query, item, config));
      } catch (e) {
        errors.push({ paper: item.paper, error: e instanceof Error ? e.message : String(e) });
      }
    }
  });
  await Promise.all(workers);
  return { judgements, errors };
}
