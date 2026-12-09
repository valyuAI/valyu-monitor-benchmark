import { SOURCES } from "./sources";
import type { ProviderCost, ProviderId } from "./types";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const MIN_MS = 60_000;
const MONTH_DAYS = 30;
const MONTH_HOURS = 24 * MONTH_DAYS; // 720 h
const MONTH_MINUTES = 60 * MONTH_HOURS; // 43,200 min

/** Firecrawl baseline monthly estimate ($24/mo; actual billing varies by search candidates & matches). Override via BENCH_FIRECRAWL_MONTHLY_USD. */
const FIRECRAWL_MONTHLY_USD = 24;
/** Perplexity Monitor API: $1 per 1,000 runs ($0.001 / run, reported directly in usage.cost.total_cost), run every 1 min. */
const PERPLEXITY_USD_PER_RUN = 0.001;
const PERPLEXITY_INTERVAL_MIN = 1;
/** Exa Monitors v2 published rate: $2 per 1,000 runs ($0.002 / run). */
const EXA_USD_PER_RUN = 0.002;
/** Parallel Monitor API published rate: $3 per 1,000 checks ($0.003 / check). */
const PARALLEL_USD_PER_CHECK = 0.003;
/**
 * Valyu Monitor pricing (price version 2026-11-18). Each day a monitor is active it is charged the daily credits of every priced dataset it
 * is pinned to (every priced dataset when it is not pinned), or a flat 20 when it has no priced source at all. 160 credits = $1.
 */
const VALYU_CREDITS_PER_USD = 160;
const VALYU_DATASET_DAILY_CREDITS: Record<string, number> = {
  arxiv: 40,
  pubmed: 20,
  patents_us: 5,
  patents_eu: 5,
  clinicaltrials: 5,
  biorxiv: 5,
  medrxiv: 5,
  chemrxiv: 5,
};
const VALYU_FLAT_DAILY_CREDITS = 20;
const SOURCE_LABEL: Record<string, string> = Object.fromEntries(SOURCES.map((s) => [s.id, s.label]));

/** The daily credits a Valyu monitor watching `sources` (null: not pinned) is charged, and what they are made of. */
function valyuDailyCredits(sources: string[] | null): { credits: number; parts: [string, number][] } {
  const priced = Object.keys(VALYU_DATASET_DAILY_CREDITS);
  const charged = sources ? priced.filter((d) => sources.includes(d)) : priced;
  const parts: [string, number][] = charged.length
    ? charged.map((d) => [SOURCE_LABEL[d] ?? d, VALYU_DATASET_DAILY_CREDITS[d]])
    : [["flat", VALYU_FLAT_DAILY_CREDITS]];
  return { credits: parts.reduce((sum, [, c]) => sum + c, 0), parts };
}

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** Raw billing telemetry captured while reading a provider's runs/checks. */
export interface ProviderUsage {
  /** Exact USD summed from API responses (e.g. Perplexity `usage.cost.total_cost`). */
  apiUsd?: number;
  /** Exact credits summed from API responses (e.g. Firecrawl `actualCredits`). */
  apiCredits?: number;
  /** Number of runs/checks read from the API. */
  runsRead?: number;
  /** True if the provider's history was truncated at MAX_PAGES, so apiUsd/apiCredits cover only the newest window. */
  truncated?: boolean;
}

/**
 * Computes transparent spend, projected 30-day monthly cost, and $/relevant paper for one provider in a benchmark.
 * Uses API-reported billing fields when available (Perplexity `usage.cost.total_cost`, Firecrawl `actualCredits`)
 * and published monitor pricing schedules otherwise.
 */
export function computeProviderCost(params: {
  provider: ProviderId;
  createdAt: number | null;
  now: number;
  papers: number;
  relevantPapers: number;
  usage?: ProviderUsage;
  /** The sources the provider's monitor is pinned to (null: not pinned); Valyu's price depends on them. */
  sources?: string[] | null;
}): ProviderCost {
  const { provider, createdAt, now, relevantPapers, usage, sources = null } = params;
  const elapsedMs = createdAt !== null ? Math.max(0, now - createdAt) : 0;
  const elapsedMin = elapsedMs / MIN_MS;
  const elapsedHours = elapsedMs / HOUR_MS;

  let spentUsd: number | null = null;
  let monthlyUsd: number | null = null;
  let basis: ProviderCost["basis"] = "published";
  let unitRate = "";

  if (provider === "perplexity") {
    unitRate = `$0.001 / run (every ${PERPLEXITY_INTERVAL_MIN} min)`;
    // Every run costs $0.001 (confirmed via API `usage.cost.total_cost`).
    // If history was not truncated, use the exact API sum; if truncated, extrapolate from elapsed runs × API unit rate.
    const apiUnit = usage?.runsRead && usage.apiUsd !== undefined ? usage.apiUsd / usage.runsRead : PERPLEXITY_USD_PER_RUN;
    if (usage?.apiUsd !== undefined && !usage.truncated) {
      spentUsd = usage.apiUsd;
      basis = "api";
    } else if (createdAt !== null) {
      spentUsd = Math.max(usage?.apiUsd ?? 0, Math.floor(elapsedMin / PERPLEXITY_INTERVAL_MIN) * apiUnit);
      basis = usage?.apiUsd !== undefined ? "api" : "published";
    }
    monthlyUsd = (MONTH_MINUTES / PERPLEXITY_INTERVAL_MIN) * apiUnit;
  } else if (provider === "firecrawl") {
    const flatMonthly = envNumber("BENCH_FIRECRAWL_MONTHLY_USD", FIRECRAWL_MONTHLY_USD);
    unitRate = `~$${flatMonthly.toFixed(2)}/mo baseline (variable: deducts credits on search candidates & matches)`;
    basis = "published";
    monthlyUsd = flatMonthly;
    if (createdAt !== null) {
      spentUsd = (elapsedHours / MONTH_HOURS) * flatMonthly;
    }
  } else if (provider === "exa") {
    unitRate = "$0.002 / run (every 1 h)";
    const runs = usage?.runsRead !== undefined && !usage.truncated ? usage.runsRead : Math.floor(elapsedHours);
    if (createdAt !== null) {
      spentUsd = Math.max(0, runs) * EXA_USD_PER_RUN;
    }
    monthlyUsd = MONTH_HOURS * EXA_USD_PER_RUN;
  } else if (provider === "parallel") {
    unitRate = "$0.003 / check (every 1 h)";
    if (createdAt !== null) {
      spentUsd = Math.floor(elapsedHours) * PARALLEL_USD_PER_CHECK;
    }
    monthlyUsd = MONTH_HOURS * PARALLEL_USD_PER_CHECK;
  } else {
    // Valyu Monitor: the sum of its pinned datasets' daily credits; BENCH_VALYU_CREDITS_PER_DAY replaces that sum when set.
    const priced = valyuDailyCredits(sources);
    const override = envNumber("BENCH_VALYU_CREDITS_PER_DAY", NaN);
    const creditsPerDay = Number.isNaN(override) ? priced.credits : override;
    const usdPerCredit = envNumber("BENCH_VALYU_USD_PER_CREDIT", 1 / VALYU_CREDITS_PER_USD);
    const dailyUsd = creditsPerDay * usdPerCredit;
    const breakdown = Number.isNaN(override) ? priced.parts.map(([name, c]) => `${name} ${c}`).join(" + ") : "set by BENCH_VALYU_CREDITS_PER_DAY";
    unitRate = `${creditsPerDay} credits / day (${breakdown}; $${usdPerCredit.toFixed(5)}/credit)`;
    if (createdAt !== null) {
      spentUsd = (elapsedMs / DAY_MS) * dailyUsd;
    }
    monthlyUsd = dailyUsd * MONTH_DAYS;
  }

  const costPerRelevantUsd = spentUsd !== null && relevantPapers > 0 ? spentUsd / relevantPapers : null;

  return {
    basis,
    unitRate,
    spentUsd,
    monthlyUsd,
    costPerRelevantUsd,
    apiCredits: usage?.apiCredits ?? null,
    runsRead: usage?.runsRead ?? null,
  };
}
