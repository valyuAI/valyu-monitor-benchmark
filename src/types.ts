export type ProviderId = "valyu" | "perplexity" | "firecrawl" | "exa" | "parallel";

export interface Source {
  id: string;
  label: string;
  domain: string;
}

export interface ProviderMeta {
  id: ProviderId;
  label: string;
  fastest: string;
  /** Can watch the whole internet (no domain filter). Valyu cannot. */
  supportsNone: boolean;
  note: string;
}

/** One provider's choice in a benchmark: some academic sources, or null for no domain filter */
export interface Pick {
  provider: ProviderId;
  sources: string[] | null;
}

export interface Entry extends Pick {
  remoteId: string | null;
  createdAt: number | null;
  error: string | null;
  /** Set while a retry is under way, so two clicks never create two monitors */
  retryingAt?: number;
}

export interface Benchmark {
  id: string;
  query: string;
  createdAt: number;
  entries: Entry[];
  /** Excluded from All Benchmarks aggregation, Judge All, and background refresh while keeping history readable. */
  archived?: boolean;
}

export interface PaperInfo {
  key: string;
  /** When the paper became public (arXiv: scheduled 20:00 ET announcement; PubMed: entry time; bioRxiv/medRxiv: posting day). */
  publishedAt: number | null;
  /** For arXiv, the author's v1 submission timestamp (earlier than announcement). */
  submittedAt?: number | null;
  precision: "exact" | "minute" | "day" | null;
  title: string | null;
  /** Canonical abstract from the paper's source API, used for blind LLM judging. */
  abstract?: string | null;
  /** Extracted full paper text (from Valyu /v1/contents or arXiv HTML fallback), cached once per paper for blind LLM judging. */
  fullText?: string | null;
  fullTextSource?: "valyu_contents" | "arxiv_html" | null;
  /** Bumped when metadata resolution changes (e.g. arXiv announcement time + abstracts) so cached records refresh automatically. */
  schemaVersion?: number;
  checkedAt: number;
}

/** One match a provider recorded: when (provider timestamp or alert-receipt time) and which paper */
export interface Match {
  at: number | null;
  day: string | null;
  papers: string[];
  title: string | null;
}

/** Persisted earliest match per (benchmark, provider, paper), so matches never disappear when a provider's history rolls past MAX_PAGES. */
export interface StoredMatch {
  benchmarkId: string;
  provider: ProviderId;
  paper: string;
  at: number | null;
  day: string | null;
  title: string | null;
}

export interface ProviderMatch {
  at: number | null;
  day: string | null;
  title: string | null;
  latencyMs: number | null;
  /** The paper was published after this provider's monitor existed, so it counts towards speed */
  afterMonitor: boolean;
}

export type JudgeLabel = "FailsM" | "SM" | "HM" | "FullyM";

/** Blind LLM-as-a-judge evaluation of one paper against one benchmark's query (0–4 Needs-Met relevance scale). */
export interface PaperJudgement {
  benchmarkId: string;
  paper: string;
  rating: 0 | 1 | 2 | 3 | 4;
  label: JudgeLabel;
  topicMatch: "pass" | "fail";
  criteriaMatch: "pass" | "partial" | "fail";
  reasoning: string;
  model: string;
  judgedAt: number;
}

export interface JudgeStatus {
  configured: boolean;
  model: string | null;
  judgedCount: number;
  totalPapers: number;
  pooledRelevantCount: number;
}

export interface ResultRow {
  paper: string;
  url: string;
  title: string | null;
  abstract: string | null;
  publishedAt: number | null;
  submittedAt: number | null;
  precision: PaperInfo["precision"];
  first: ProviderId | null;
  byProvider: Partial<Record<ProviderId, ProviderMatch>>;
  judgement: PaperJudgement | null;
}

export interface ProviderCost {
  /** "api" when derived from provider API billing fields (Perplexity total_cost, Firecrawl actualCredits); "published" when derived from published rate × schedule. */
  basis: "api" | "published";
  unitRate: string;
  spentUsd: number | null;
  monthlyUsd: number | null;
  costPerRelevantUsd: number | null;
  apiCredits: number | null;
  runsRead: number | null;
}

export interface Summary {
  provider: ProviderId;
  papers: number;
  firstCount: number;
  medianLatencyMs: number | null;
  counted: number;
  firstMatchAt: number | null;
  lastMatchAt: number | null;
  error: string | null;
  /** Non-fatal monitor health warning (e.g. paused or out of credits), kept separate from read errors so persisted matches still display */
  warning?: string | null;
  /** The provider's history went past what is read, so an earlier match of a paper could be missing */
  truncated: boolean;
  /** LLM-as-a-judge metrics (computed blindly over canonical paper title + abstract) */
  judgedPapers: number;
  relevantPapers: number;
  precision: number | null;
  recall: number | null;
  f1: number | null;
  meanRating: number | null;
  meanGain: number | null;
  relevantMedianLatencyMs: number | null;
  relevantCounted: number;
  relevantFirstCount: number;
  /** Cost metrics (API-reported where available, else published monitor pricing) */
  cost?: ProviderCost;
}

/** What every provider's record looked like at one reading: kept so the progress over time can be seen. */
export interface Snapshot {
  benchmarkId: string;
  takenAt: number;
  summary: Summary[];
}

export interface Results {
  benchmark: Benchmark;
  summary: Summary[];
  rows: ResultRow[];
  judge: JudgeStatus;
  readAt: number;
}

export interface GlobalProviderSummary {
  provider: ProviderId;
  benchmarks: number;
  papers: number;
  judgedPapers: number;
  relevantPapers: number;
  pooledRelevantPapers: number;
  precision: number | null;
  recall: number | null;
  f1: number | null;
  meanRating: number | null;
  meanGain: number | null;
  medianLatencyMs: number | null;
  counted: number;
  relevantMedianLatencyMs: number | null;
  relevantCounted: number;
  firstCount: number;
  relevantFirstCount: number;
  spentUsd: number | null;
  costPerRelevantUsd: number | null;
}

export interface ValyuVsProvider {
  provider: ProviderId;
  f1Delta: number | null;
  precisionDelta: number | null;
  recallDelta: number | null;
  meanRatingDelta: number | null;
  /** otherMedian / valyuMedian (>1 means Valyu is faster). Uses relevantMedianLatencyMs when both have it, else medianLatencyMs. */
  speedup: number | null;
  /** otherMedian - valyuMedian in ms (>0 means Valyu is faster). */
  medianLeadMs: number | null;
  speedBasis: "relevant" | "all" | null;
  /** Head-to-head on shared timed alerts across all benchmarks. */
  sharedAlerts: number;
  valyuFirstCount: number;
  otherFirstCount: number;
  tieCount: number;
  valyuWinRate: number | null;
  /** Median of (other.at - valyu.at) over shared timed alerts (>0 means Valyu alerted earlier). */
  headToHeadMedianLeadMs: number | null;
  costPerRelevantDelta: number | null;
}

export interface ValyuLeadSummary {
  bestOtherF1: { provider: ProviderId; value: number } | null;
  f1LeadOverBest: number | null;
  fastestOther: { provider: ProviderId; medianMs: number } | null;
  speedupOverFastestOther: number | null;
  medianLeadOverFastestOtherMs: number | null;
  totalSharedAlerts: number;
  totalValyuFirst: number;
  overallWinRate: number | null;
  overallHeadToHeadMedianLeadMs: number | null;
  vsProviders: ValyuVsProvider[];
}

export interface GlobalResults {
  benchmarkCount: number;
  providers: GlobalProviderSummary[];
  valyuLead: ValyuLeadSummary | null;
  judge: JudgeStatus;
  readAt: number;
}

/** A request the operator can fix (a bad query, a source a provider cannot take). Shown as is, with `status` when it is not the route's default. */
export class BenchmarkError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

/** A provider refused or failed a call. */
export class ProviderError extends Error {}
