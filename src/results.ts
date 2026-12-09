import { computeProviderCost, type ProviderUsage } from "./cost";
import { RELEVANCE_GAIN, RELEVANT_MIN_RATING } from "./judge";
import { paperUrl } from "./papers";
import { PROVIDERS, isProvider } from "./sources";
import type {
  Benchmark,
  GlobalProviderSummary,
  GlobalResults,
  Match,
  PaperInfo,
  PaperJudgement,
  ProviderId,
  ProviderMatch,
  ResultRow,
  Results,
  Summary,
  ValyuLeadSummary,
  ValyuVsProvider,
} from "./types";

export interface ProviderRead {
  matches: Match[];
  cut: boolean;
  error: string | null;
  warning?: string | null;
  usage?: ProviderUsage;
}

/**
 * PubMed stamps `PubStatus="pubmed"` ~8–20 min after a batch first becomes visible, so real-time alerts land slightly
 * before `publishedAt`. Clamp small negative PubMed skew (up to 30 min) to 0 ms instead of silently dropping instant alerts,
 * while keeping the strict 1-minute guard for exact-clock sources like arXiv.
 */
const PUBMED_SKEW_FLOOR_MS = -30 * 60_000;
const EXACT_SKEW_FLOOR_MS = -60_000;

function effectiveLatencyMs(paper: string, m: ProviderMatch): number | null {
  if (m.latencyMs === null || !m.afterMonitor) return null;
  const floor = paper.startsWith("pmid:") ? PUBMED_SKEW_FLOOR_MS : EXACT_SKEW_FLOOR_MS;
  if (m.latencyMs < floor) return null;
  return Math.max(0, m.latencyMs);
}

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** The papers each provider matched, in the order seen, as the earliest match per paper */
export function foundPapers(reads: Partial<Record<ProviderId, ProviderRead>>): Record<string, Partial<Record<ProviderId, { at: number | null; day: string | null; title: string | null }>>> {
  const found: Record<string, Partial<Record<ProviderId, { at: number | null; day: string | null; title: string | null }>>> = {};
  for (const [provider, read] of Object.entries(reads) as [ProviderId, ProviderRead][]) {
    if (!isProvider(provider)) continue;
    for (const m of read.matches) {
      for (const paper of m.papers) {
        const have = (found[paper] ??= {})[provider];
        const sortKey = m.at ?? Infinity;
        if (!have || sortKey < (have.at ?? Infinity)) found[paper][provider] = { at: m.at, day: m.day, title: m.title };
      }
    }
  }
  return found;
}

/**
 * Lines each provider's own record up paper by paper: its own time for its first match, how long after publishing that was, who was
 * first, and (when judged) blind LLM-as-a-judge relevance metrics (precision, pooled recall, F1, mean rating/gain, and relevant-only speed).
 * The median counts only papers published after that provider's monitor existed (older ones say nothing about its speed). A provider that
 * matches without an alert timestamp are excluded from speed and first-to-alert; a paper only one provider found has no first (nobody was beaten).
 * Every row is returned, newest first; the service caps what it shows.
 */
export function buildResults(
  bench: Benchmark,
  reads: Partial<Record<ProviderId, ProviderRead>>,
  papers: Record<string, PaperInfo>,
  now = Date.now(),
  judgements: Record<string, PaperJudgement> = {},
  judgeMeta: { configured: boolean; model: string | null } = { configured: false, model: null },
): Results {
  const activeEntries = bench.entries.filter((e) => isProvider(e.provider));
  const activeBench = activeEntries.length === bench.entries.length ? bench : { ...bench, entries: activeEntries };
  const found = foundPapers(reads);
  const created = Object.fromEntries(activeBench.entries.map((e) => [e.provider, e.createdAt])) as Record<string, number | null>;

  const rows: ResultRow[] = Object.entries(found).map(([paper, by]) => {
    const info = papers[paper];
    const published = info?.publishedAt ?? null;
    const timed = (Object.keys(by) as ProviderId[]).filter((p) => by[p]!.at !== null);
    const first = timed.length >= 2 ? timed.reduce((a, b) => (by[a]!.at! <= by[b]!.at! ? a : b)) : null;
    const byProvider: Partial<Record<ProviderId, ProviderMatch>> = {};
    for (const p of Object.keys(by) as ProviderId[]) {
      const v = by[p]!;
      byProvider[p] = {
        at: v.at, day: v.day, title: v.title,
        latencyMs: v.at !== null && published !== null ? v.at - published : null,
        afterMonitor: published !== null && created[p] != null && published >= (created[p] as number),
      };
    }
    return {
      paper, url: paperUrl(paper),
      title: info?.title ?? Object.values(by).find((v) => v?.title)?.title ?? null,
      abstract: info?.abstract ?? null,
      publishedAt: published,
      submittedAt: info?.submittedAt ?? null,
      precision: info?.precision ?? null,
      first,
      byProvider,
      judgement: judgements[paper] ?? null,
    };
  });
  rows.sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0));

  // Fair monitor quality scope: papers published after the benchmark started are eligible for judging, and each
  // provider's Precision / Pooled Recall / F1 only counts papers published after THAT provider's own monitor existed
  // (so adding a new provider later never wipes out earlier providers' scores or penalizes the newly added provider).
  const isAfterBench = (r: ResultRow) => r.publishedAt !== null && r.publishedAt >= bench.createdAt;
  const postRows = rows.filter(isAfterBench);
  const judgedCount = postRows.filter((r) => r.judgement !== null).length;
  const pooledRelevantCount = postRows.filter((r) => r.judgement !== null && r.judgement.rating >= RELEVANT_MIN_RATING).length;

  const summary: Summary[] = activeBench.entries.map((entry) => {
    const p = entry.provider;
    const mineRows = rows.filter((r) => r.byProvider[p]);
    const mine = mineRows.map((r) => r.byProvider[p]!);
    const lat = mineRows.map((r) => effectiveLatencyMs(r.paper, r.byProvider[p]!)).filter((ms): ms is number => ms !== null);
    const times = mine.map((m) => m.at).filter((t): t is number => t !== null);

    const isAfterProvider = (r: ResultRow) => r.publishedAt !== null && entry.createdAt !== null && r.publishedAt >= entry.createdAt;
    const providerPoolRelevant = rows.filter((r) => isAfterProvider(r) && r.judgement !== null && r.judgement.rating >= RELEVANT_MIN_RATING).length;
    const postMineRows = mineRows.filter(isAfterProvider);
    const judgedRows = postMineRows.filter((r) => r.judgement !== null);
    const relevantRows = judgedRows.filter((r) => r.judgement!.rating >= RELEVANT_MIN_RATING);
    const precision = judgedRows.length ? relevantRows.length / judgedRows.length : null;
    const recall = providerPoolRelevant ? relevantRows.length / providerPoolRelevant : null;
    const f1 = precision !== null && recall !== null ? (precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0) : null;
    const meanRating = judgedRows.length ? judgedRows.reduce((acc, r) => acc + r.judgement!.rating, 0) / judgedRows.length : null;
    const meanGain = judgedRows.length ? judgedRows.reduce((acc, r) => acc + RELEVANCE_GAIN[r.judgement!.rating], 0) / judgedRows.length : null;
    const relLat = relevantRows
      .map((r) => effectiveLatencyMs(r.paper, r.byProvider[p]!))
      .filter((ms): ms is number => ms !== null);

    return {
      provider: p, papers: mine.length, firstCount: rows.filter((r) => r.first === p).length,
      medianLatencyMs: median(lat), counted: lat.length,
      firstMatchAt: times.length ? Math.min(...times) : null, lastMatchAt: times.length ? Math.max(...times) : null,
      error: reads[p]?.error ?? null, ...(reads[p]?.warning ? { warning: reads[p]!.warning } : {}), truncated: reads[p]?.cut ?? false,
      judgedPapers: judgedRows.length,
      relevantPapers: relevantRows.length,
      precision,
      recall,
      f1,
      meanRating,
      meanGain,
      relevantMedianLatencyMs: median(relLat),
      relevantCounted: relLat.length,
      relevantFirstCount: relevantRows.filter((r) => r.first === p).length,
      cost: computeProviderCost({
        provider: p,
        createdAt: entry.createdAt,
        now,
        papers: mine.length,
        relevantPapers: relevantRows.length,
        usage: reads[p]?.usage,
        sources: entry.sources,
      }),
    };
  });
  return {
    benchmark: activeBench,
    summary,
    rows,
    judge: {
      configured: judgeMeta.configured,
      model: judgeMeta.model,
      judgedCount,
      totalPapers: postRows.length,
      pooledRelevantCount,
    },
    readAt: now,
  };
}

const diff = (a: number | null, b: number | null): number | null => (a !== null && b !== null ? a - b : null);

function pickSpeedPair(a: GlobalProviderSummary, b: GlobalProviderSummary): { aMs: number; bMs: number; basis: "relevant" | "all" } | null {
  if (a.relevantMedianLatencyMs !== null && b.relevantMedianLatencyMs !== null) {
    return { aMs: a.relevantMedianLatencyMs, bMs: b.relevantMedianLatencyMs, basis: "relevant" };
  }
  if (a.medianLatencyMs !== null && b.medianLatencyMs !== null) {
    return { aMs: a.medianLatencyMs, bMs: b.medianLatencyMs, basis: "all" };
  }
  return null;
}

function buildValyuLead(providers: GlobalProviderSummary[], allResults: Results[]): ValyuLeadSummary | null {
  const valyu = providers.find((p) => p.provider === "valyu");
  if (!valyu) return null;

  const others = providers.filter((p) => p.provider !== "valyu");
  const allHeadToHeadDiffs: number[] = [];

  const vsProviders: ValyuVsProvider[] = others.map((other) => {
    const speed = pickSpeedPair(valyu, other);
    const speedup = speed && speed.aMs > 0 ? speed.bMs / speed.aMs : null;
    const medianLeadMs = speed ? speed.bMs - speed.aMs : null;

    const diffs: number[] = [];
    let valyuFirstCount = 0;
    let otherFirstCount = 0;
    let tieCount = 0;

    for (const res of allResults) {
      const hasValyu = res.benchmark.entries.some((e) => e.provider === "valyu");
      const hasOther = res.benchmark.entries.some((e) => e.provider === other.provider);
      if (!hasValyu || !hasOther) continue;

      for (const row of res.rows) {
        const vm = row.byProvider.valyu;
        const om = row.byProvider[other.provider];
        if (vm?.at === null || vm?.at === undefined || om?.at === null || om?.at === undefined) continue;
        const lead = om.at - vm.at;
        diffs.push(lead);
        allHeadToHeadDiffs.push(lead);
        if (lead > 0) valyuFirstCount++;
        else if (lead < 0) otherFirstCount++;
        else tieCount++;
      }
    }

    const sharedAlerts = diffs.length;
    return {
      provider: other.provider,
      f1Delta: diff(valyu.f1, other.f1),
      precisionDelta: diff(valyu.precision, other.precision),
      recallDelta: diff(valyu.recall, other.recall),
      meanRatingDelta: diff(valyu.meanRating, other.meanRating),
      speedup,
      medianLeadMs,
      speedBasis: speed?.basis ?? null,
      sharedAlerts,
      valyuFirstCount,
      otherFirstCount,
      tieCount,
      valyuWinRate: sharedAlerts > 0 ? valyuFirstCount / sharedAlerts : null,
      headToHeadMedianLeadMs: median(diffs),
      costPerRelevantDelta: diff(other.costPerRelevantUsd, valyu.costPerRelevantUsd),
    };
  });

  const othersWithF1 = others.filter((o): o is GlobalProviderSummary & { f1: number } => o.f1 !== null);
  const bestOther = othersWithF1.length ? othersWithF1.reduce((best, cur) => (cur.f1 > best.f1 ? cur : best)) : null;
  const bestOtherF1 = bestOther ? { provider: bestOther.provider, value: bestOther.f1 } : null;
  const f1LeadOverBest = valyu.f1 !== null && bestOtherF1 ? valyu.f1 - bestOtherF1.value : null;

  const useRelevantSpeed = valyu.relevantMedianLatencyMs !== null && others.some((o) => o.relevantMedianLatencyMs !== null);
  const getSpeed = (p: GlobalProviderSummary) => (useRelevantSpeed ? p.relevantMedianLatencyMs : p.medianLatencyMs);
  const valyuSpeed = getSpeed(valyu);
  const othersWithSpeed = others
    .map((o) => ({ provider: o.provider, medianMs: getSpeed(o) }))
    .filter((x): x is { provider: ProviderId; medianMs: number } => x.medianMs !== null && x.medianMs > 0);
  const fastestOther = othersWithSpeed.length ? othersWithSpeed.reduce((best, cur) => (cur.medianMs < best.medianMs ? cur : best)) : null;
  const speedupOverFastestOther = valyuSpeed !== null && valyuSpeed > 0 && fastestOther ? fastestOther.medianMs / valyuSpeed : null;
  const medianLeadOverFastestOtherMs = valyuSpeed !== null && fastestOther ? fastestOther.medianMs - valyuSpeed : null;

  const totalSharedAlerts = vsProviders.reduce((acc, v) => acc + v.sharedAlerts, 0);
  const totalValyuFirst = vsProviders.reduce((acc, v) => acc + v.valyuFirstCount, 0);

  return {
    bestOtherF1,
    f1LeadOverBest,
    fastestOther,
    speedupOverFastestOther,
    medianLeadOverFastestOtherMs,
    totalSharedAlerts,
    totalValyuFirst,
    overallWinRate: totalSharedAlerts > 0 ? totalValyuFirst / totalSharedAlerts : null,
    overallHeadToHeadMedianLeadMs: median(allHeadToHeadDiffs),
    vsProviders,
  };
}

/**
 * Aggregates every provider's quality, speed, and cost across all benchmarks and computes how far ahead Valyu is compared to every
 * other provider (F1/precision/recall deltas, median speedup, and head-to-head shared-alert win rate).
 */
export function buildGlobalResults(
  allResults: Results[],
  judgeMeta: { configured: boolean; model: string | null } = { configured: false, model: null },
  now = Date.now(),
): GlobalResults {
  const seen = new Set<ProviderId>();
  for (const res of allResults) {
    for (const e of res.benchmark.entries) seen.add(e.provider);
  }
  const order = PROVIDERS.map((p) => p.id).filter((id) => seen.has(id));

  const providers: GlobalProviderSummary[] = order.map((p) => {
    let benchmarks = 0;
    let papers = 0;
    let judgedPapers = 0;
    let relevantPapers = 0;
    let pooledRelevantPapers = 0;
    let ratingSum = 0;
    let gainSum = 0;
    let firstCount = 0;
    let relevantFirstCount = 0;
    let spentSum = 0;
    let hasSpent = false;
    const latencies: number[] = [];
    const relLatencies: number[] = [];

    for (const res of allResults) {
      const entry = res.benchmark.entries.find((e) => e.provider === p);
      if (!entry) continue;
      benchmarks++;

      const s = res.summary.find((x) => x.provider === p);
      if (s) {
        papers += s.papers;
        firstCount += s.firstCount;
        relevantFirstCount += s.relevantFirstCount;
        if (s.cost?.spentUsd !== null && s.cost?.spentUsd !== undefined) {
          spentSum += s.cost.spentUsd;
          hasSpent = true;
        }
      }

      const isAfterProvider = (r: ResultRow) => r.publishedAt !== null && entry.createdAt !== null && r.publishedAt >= entry.createdAt;
      for (const r of res.rows) {
        const afterProvider = isAfterProvider(r);
        if (afterProvider && r.judgement !== null && r.judgement.rating >= RELEVANT_MIN_RATING) {
          pooledRelevantPapers++;
        }
        const m = r.byProvider[p];
        if (!m) continue;
        const latMs = effectiveLatencyMs(r.paper, m);
        if (latMs !== null) latencies.push(latMs);

        if (afterProvider && r.judgement !== null) {
          judgedPapers++;
          ratingSum += r.judgement.rating;
          gainSum += RELEVANCE_GAIN[r.judgement.rating];
          if (r.judgement.rating >= RELEVANT_MIN_RATING) {
            relevantPapers++;
            if (latMs !== null) relLatencies.push(latMs);
          }
        }
      }
    }

    const precision = judgedPapers > 0 ? relevantPapers / judgedPapers : null;
    const recall = pooledRelevantPapers > 0 ? relevantPapers / pooledRelevantPapers : null;
    const f1 = precision !== null && recall !== null ? (precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0) : null;
    const spentUsd = hasSpent ? spentSum : null;

    return {
      provider: p,
      benchmarks,
      papers,
      judgedPapers,
      relevantPapers,
      pooledRelevantPapers,
      precision,
      recall,
      f1,
      meanRating: judgedPapers > 0 ? ratingSum / judgedPapers : null,
      meanGain: judgedPapers > 0 ? gainSum / judgedPapers : null,
      medianLatencyMs: median(latencies),
      counted: latencies.length,
      relevantMedianLatencyMs: median(relLatencies),
      relevantCounted: relLatencies.length,
      firstCount,
      relevantFirstCount,
      spentUsd,
      costPerRelevantUsd: spentUsd !== null && relevantPapers > 0 ? spentUsd / relevantPapers : null,
    };
  });

  return {
    benchmarkCount: allResults.length,
    providers,
    valyuLead: buildValyuLead(providers, allResults),
    judge: {
      configured: judgeMeta.configured,
      model: judgeMeta.model,
      judgedCount: allResults.reduce((acc, r) => acc + r.judge.judgedCount, 0),
      totalPapers: allResults.reduce((acc, r) => acc + r.judge.totalPapers, 0),
      pooledRelevantCount: allResults.reduce((acc, r) => acc + r.judge.pooledRelevantCount, 0),
    },
    readAt: now,
  };
}
