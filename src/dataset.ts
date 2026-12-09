import fs from "node:fs";
import path from "node:path";
import { buildGlobalResults, buildResults, type ProviderRead } from "./results";
import type { Benchmark, GlobalResults, PaperInfo, PaperJudgement, ProviderId, StoredMatch } from "./types";

export const DEFAULT_DATA_DIR = path.resolve(import.meta.dirname, "../data");

export function formatDuration(ms: number | null): string {
  if (ms === null) return "—";
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const totalMin = Math.round(sec / 60);
  if (totalMin < 60) return `${Math.floor(sec / 60)}m ${sec % 60}s`;
  const hrs = Math.floor(totalMin / 60);
  return `${hrs}h ${totalMin % 60}m`;
}

export function formatPct(v: number | null): string {
  return v === null ? "—" : `${(v * 100).toFixed(1)}%`;
}

export function evaluateDataset(options?: { dataDir?: string; judgementsPath?: string }): {
  global: GlobalResults;
  model: string | null;
} {
  const dir = options?.dataDir ?? DEFAULT_DATA_DIR;
  const queries = JSON.parse(fs.readFileSync(path.join(dir, "queries.json"), "utf8")) as (Benchmark & { readAt: number })[];
  const matches = JSON.parse(fs.readFileSync(path.join(dir, "matches.json"), "utf8")) as StoredMatch[];
  const papers = JSON.parse(fs.readFileSync(path.join(dir, "papers.json"), "utf8")) as Record<string, PaperInfo>;
  const judgementsPath = options?.judgementsPath ?? path.join(dir, "judgements.json");
  const judgements = JSON.parse(fs.readFileSync(judgementsPath, "utf8")) as PaperJudgement[];

  const model = judgements[0]?.model ?? null;
  const perBench = queries.map((q) => {
    const reads: Partial<Record<ProviderId, ProviderRead>> = {};
    for (const m of matches) {
      if (m.benchmarkId !== q.id) continue;
      (reads[m.provider] ??= { matches: [], cut: false, error: null }).matches.push({
        at: m.at,
        day: m.day,
        papers: [m.paper],
        title: m.title,
      });
    }
    const bJudgements: Record<string, PaperJudgement> = {};
    for (const j of judgements) {
      if (j.benchmarkId === q.id) bJudgements[j.paper] = j;
    }
    return buildResults(q, reads, papers, q.readAt, bJudgements, { configured: true, model });
  });

  const global = buildGlobalResults(perBench, { configured: true, model }, queries[0]?.readAt ?? Date.now());
  return { global, model };
}
