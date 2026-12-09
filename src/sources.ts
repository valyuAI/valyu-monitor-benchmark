import type { ProviderId, ProviderMeta, Source } from "./types";

/** The academic sources Valyu watches, and the domain each lives on for a provider that filters by domain. */
export const SOURCES: Source[] = [
  { id: "arxiv", label: "arXiv", domain: "arxiv.org" },
  { id: "pubmed", label: "PubMed", domain: "pubmed.ncbi.nlm.nih.gov" },
  { id: "biorxiv", label: "bioRxiv", domain: "biorxiv.org" },
  { id: "medrxiv", label: "medRxiv", domain: "medrxiv.org" },
  { id: "chemrxiv", label: "ChemRxiv", domain: "chemrxiv.org" },
];

export const SOURCE_IDS = SOURCES.map((s) => s.id);
export const DOMAIN: Record<string, string> = Object.fromEntries(SOURCES.map((s) => [s.id, s.domain]));

export const PROVIDERS: ProviderMeta[] = [
  { id: "valyu", label: "Valyu", fastest: "each new paper", supportsNone: false, note: "Alerts as each paper arrives. Watches only its own sources, so it cannot search the whole internet." },
  { id: "perplexity", label: "Perplexity", fastest: "every 1 min", supportsNone: true, note: "Runs every minute, its fastest. Billed per run ($1 per 1,000, ~$43.20/mo)." },
  { id: "firecrawl", label: "Firecrawl", fastest: "every 5 min", supportsNone: true, note: "Checks every 5 minutes, its fastest. Its search query is capped at 256 characters; the goal carries the full query." },
  { id: "exa", label: "Exa", fastest: "every 1 h", supportsNone: true, note: "Hourly, its fastest, and a run can start up to 30 minutes late." },
  { id: "parallel", label: "Parallel", fastest: "every 1 h", supportsNone: true, note: "Hourly, its fastest. Timestamped on alert receipt/observation when events omit clock time." },
];

export const providerMeta = (id: string): ProviderMeta | undefined => PROVIDERS.find((p) => p.id === id);
export const isProvider = (id: string): id is ProviderId => PROVIDERS.some((p) => p.id === id);
