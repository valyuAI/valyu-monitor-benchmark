# Valyu Monitor API Benchmark — Evaluation Kit & Dataset

Reproducibility dataset, scoring engine, arXiv `v1` publish-time verifier, and blind LLM-as-a-judge harness for the **Valyu Monitor API Benchmark**.

![Valyu Monitor API Benchmark](./assets/benchmark.png)

## Headline Results

<!-- RESULTS:START -->
7 live research queries across arXiv, PubMed, bioRxiv, medRxiv, and ChemRxiv · **280 papers judged blind** (`deepseek/deepseek-v4.1-flash`) · **181 pooled relevant papers**.

| Provider | Coverage | Overall Quality (F1) | Timing (Median) |
| --- | ---: | ---: | ---: |
| **Valyu** | **84.0%** | **74.3%** | **56s** |
| **Exa** | 29.8% | 43.9% | 4h 14m |
| **Perplexity** | 16.6% | 26.5% | 15h 45m |
| **Parallel** | 9.4% | 16.8% | 18h 34m |
| **Firecrawl** | 1.4% | 2.6% | 3h 8m |

- **Head-to-head speed:** On papers alerted by both Valyu and a competitor, Valyu alerted first on **63 / 65 shared alerts (96.9%)** — **27 / 27 (100%)** ahead of Perplexity (median lead **15h 27m**) and **35 / 37 (94.6%)** ahead of Exa (median lead **4h 7m**) and **1 / 1 (100%)** ahead of Parallel (median lead **19h 15m**).
<!-- RESULTS:END -->

## Quickstart (0 API keys required)

```bash
npm install

# 1. Reproduce every Coverage, Precision, F1, Timing, and H2H metric offline (<1s)
npm run score

# 2. Regenerate assets/benchmark.png and the README table directly from data/*.json
npm run render

# 3. Run the fairness, timestamp, and dataset unit tests offline
npm test

# 4. Optional: spot-check arXiv /abs/{id}v1 Last-Modified headers live against arxiv.org
npm run verify-timestamps              # checks 25 papers (~5s)
npm run verify-timestamps -- --all     # checks all 311 arXiv papers

# 5. Optional: re-judge all 280 papers blindly with your own LLM key/model
OPENAI_API_KEY=... JUDGE_MODEL=gpt-4.1-mini npm run rejudge
npm run score -- --judgements rejudge-gpt-4.1-mini.json
```

## Methodology

### 1. Official paper matching & post-creation fairness
- Only alerts linking an official paper identifier (arXiv ID, PubMed PMID, or bioRxiv/medRxiv/ChemRxiv DOI) from the returned item URL are counted — never citations extracted from article text (`src/papers.ts`).
- Each provider is scored only on papers publicly released **after that provider's own monitor was created**, so historical backfill results on a monitor's first run never distort speed or relevance metrics (`src/results.ts`).

### 2. Exact publication timestamps (`src/papers.ts`)
- **arXiv:** arXiv announces nightly batches starting at 20:00 ET (01:00 UTC Sun–Thu) and rolls papers out sequentially over ~5–6 hours. Using the scheduled `01:00 UTC` cutoff adds hours of artificial latency to papers published later in the rollout. We resolve the exact second each paper became publicly reachable from `HEAD https://arxiv.org/abs/{id}v1` (`Last-Modified`, which remains immutable after `v2+` revisions), falling back to `HEAD https://arxiv.org/pdf/{id}v1` only when `/abs/v1` was rebuilt >10h after its scheduled announcement (`pickArxivPublishedAt`).
- **PubMed:** Uses `PubMedPubDate[@PubStatus="pubmed"]` (minute precision; clamps small negative publish-stamp skew up to 30m to `0s`).
- **bioRxiv / medRxiv:** Posting date (day precision).

### 3. Blind LLM-as-a-Judge (`src/judge.ts`)
- Every unique eligible paper is evaluated **blind to provider identity** using only the monitor query, canonical paper title, abstract, and publication date.
- Papers are rated on a 0–4 Needs-Met relevance scale (`0–1 FailsM`, `2 SM`, `3 HM`, `4 FullyM`), splitting each query into **MAIN** vs. **AUX** criteria so optional examples never penalize relevant papers.
- Ratings **≥ 3** (`HM` / `FullyM`) count as relevant for **Coverage**, **Overall Quality (F1)**, and **Timing**.

### 4. Exact provider monitor configurations & alert timestamps
Every provider ran on the **fastest polling/streaming schedule it offers** with identical academic domain filters (`arxiv.org`, `pubmed.ncbi.nlm.nih.gov`, `biorxiv.org`, `medrxiv.org`, `chemrxiv.org`). Every alert is timestamped either with **the timestamp returned by the provider** or **the timestamp when we received/observed the alert** (for providers whose event API omits a clock time):

| Provider | Create Endpoint | Fastest Schedule Used | Read Endpoint & Alert Timestamp |
| --- | --- | --- | --- |
| **Valyu** | `POST /v1/monitor` | Real-time (each new paper) | `GET /v1/monitor/alerts` → `alert.matched_at` |
| **Perplexity** | `POST /v1/monitors` | `schedule: { type: "interval", interval: "1m" }` | `GET /v1/monitors/{id}/runs` → `run.finished_at` |
| **Firecrawl** | `POST /v2/monitor` | `schedule: { cron: "*/5 * * * *", timezone: "UTC" }` | `GET /v2/monitor/{id}/checks/{checkId}` → `page.createdAt` |
| **Exa** | `POST /monitors` | `trigger: { type: "interval", period: "1h" }` | `GET /monitors/{id}/runs` → `run.completedAt` |
| **Parallel** | `POST /v1/monitors` | `frequency: "1h"` | `GET /v1/monitors/{id}/events` → alert receipt / first-observed timestamp |

If any provider supports a faster monitor configuration or sees an issue with how its API was invoked, please open an issue or PR and we will re-run and update the results.

## Repository Structure

```text
assets/
  benchmark.png             Published benchmark chart
data/
  queries.json              The 7 standing queries, start times, and source filters
  matches.json              Every provider's earliest recorded alert per (query, paper)
  papers.json               Canonical paper metadata & exact publish timestamps
  judgements.json           All 280 blind 0–4 relevance ratings and reasoning
src/
  papers.ts                 Paper-link parsing & arXiv v1 / PubMed publish-time logic
  judge.ts                  Blind LLM-as-a-judge prompt, parser, and OpenAI-compatible runner
  results.ts                Coverage, Precision, F1, median latency, and H2H math
  cost.ts                   Transparent provider cost model
scripts/
  score.ts                  Offline CLI reproducing all headline numbers (`npm run score`)
  render.ts                 Regenerates `assets/benchmark.png` & README results from `data/*.json` (`npm run render`)
  verify-timestamps.ts      Live arXiv v1 Last-Modified verifier (`npm run verify-timestamps`)
  rejudge.ts                Bring-your-own-LLM blind re-judger (`npm run rejudge`)
tests/
  eval.test.ts              Offline unit & dataset reproducibility tests (`npm test`)
```

## License

MIT — see [LICENSE](./LICENSE).
