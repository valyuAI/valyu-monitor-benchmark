import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseJudgeReply } from "../src/judge";
import { PAPER_SCHEMA_VERSION, arxivAnnouncedAt, papersIn, pickArxivPublishedAt, resolvePublished } from "../src/papers";
import { buildGlobalResults, buildResults, type ProviderRead } from "../src/results";
import type { Benchmark, PaperInfo, PaperJudgement, ProviderId, StoredMatch } from "../src/types";

describe("paper link parsing", () => {
  it("counts official academic paper links only", () => {
    const raw =
      "https://arxiv.org/abs/2611.01234v2 https://pubmed.ncbi.nlm.nih.gov/40123456/ https://doi.org/10.1101/2026.11.10.512345v1 https://chemrxiv.org/doi/10.26434/chemrxiv-2026-abc12 https://someblog.com/crispr-news https://www.nature.com/articles/xyz https://arxiv.org/abs/hep-th/9901001";
    expect(papersIn(raw)).toEqual([
      "arxiv:2611.01234",
      "arxiv:hep-th/9901001",
      "pmid:40123456",
      "doi:10.1101/2026.11.10.512345",
      "doi:10.26434/chemrxiv-2026-abc12",
    ]);
  });
});

describe("arXiv v1 publish time resolution", () => {
  it.each([
    ["Wed 11:36 EST, before cutoff -> Wed 20:00 EST", "2026-11-18T16:36:18Z", "2026-11-19T01:00:00.000Z"],
    ["Wed 14:00 EST, at cutoff -> Thu 20:00 EST", "2026-11-18T19:00:00Z", "2026-11-20T01:00:00.000Z"],
    ["Thu 15:00 EST, after cutoff -> Sun 20:00 EST", "2026-11-19T20:00:00Z", "2026-11-23T01:00:00.000Z"],
    ["Fri 13:59 EST, before cutoff -> Sun 20:00 EST", "2026-11-20T18:59:00Z", "2026-11-23T01:00:00.000Z"],
    ["Fri 14:00 EST, at cutoff -> Mon 20:00 EST", "2026-11-20T19:00:00Z", "2026-11-24T01:00:00.000Z"],
    ["Wed 13:30 EDT, before cutoff -> Wed 20:00 EDT", "2026-07-15T17:30:00Z", "2026-07-16T00:00:00.000Z"],
  ])("%s", (_label, submitted, announced) => {
    expect(new Date(arxivAnnouncedAt(Date.parse(submitted))).toISOString()).toBe(announced);
  });

  it.each([
    ["sequential rollout -> /abs/v1 Last-Modified", "2026-12-08T01:00:00Z", "2026-12-08T05:12:26Z", null, "2026-12-08T05:12:26.000Z"],
    ["held paper (2612.08103) -> delayed /abs/v1", "2026-11-24T01:00:00Z", "2026-12-08T01:05:33Z", "2026-12-08T01:06:39Z", "2026-12-08T01:05:33.000Z"],
    ["rebuilt /abs/v1 HTML (2611.30325) -> post-schedule /pdf/v1", "2026-11-24T01:00:00Z", "2026-11-25T02:19:43Z", "2026-11-24T04:56:51Z", "2026-11-24T04:56:51.000Z"],
    ["pre-announcement PDF -> ignored in favor of /abs/v1", "2026-11-16T01:00:00Z", "2026-11-16T02:00:24Z", "2026-11-13T21:22:42Z", "2026-11-16T02:00:24.000Z"],
    ["missing HEAD -> falls back to scheduled 20:00 ET", "2026-12-08T01:00:00Z", null, null, "2026-12-08T01:00:00.000Z"],
  ])("%s", (_label, scheduled, absLm, pdfLm, expected) => {
    const out = pickArxivPublishedAt(
      Date.parse(scheduled),
      absLm ? Date.parse(absLm) : null,
      pdfLm ? Date.parse(pdfLm) : null,
    );
    expect(new Date(out).toISOString()).toBe(expected);
  });

  it("handles >=3 papers across paced workers and leaves 429 below current schemaVersion", async () => {
    vi.useFakeTimers();
    const xml = `<feed><entry><id>http://arxiv.org/abs/2612.08860v1</id><published>2026-12-05T13:03:23Z</published><title>T1</title><summary>S1</summary></entry><entry><id>http://arxiv.org/abs/2612.10999v1</id><published>2026-12-07T08:00:00Z</published><title>T2</title><summary>S2</summary></entry><entry><id>http://arxiv.org/abs/2612.10513v1</id><published>2026-12-07T07:33:33Z</published><title>T3</title><summary>S3</summary></entry></feed>`;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("export.arxiv.org/api/query")) return new Response(xml, { status: 200 });
      if (url.endsWith("/2612.08860v1")) return new Response(null, { status: 200, headers: { "last-modified": "Tue, 08 Dec 2026 02:21:45 GMT" } });
      if (url.endsWith("/2612.10999v1")) return new Response(null, { status: 200, headers: { "last-modified": "Tue, 08 Dec 2026 03:10:00 GMT" } });
      return new Response(null, { status: 429 });
    });
    try {
      const p = resolvePublished(["arxiv:2612.08860", "arxiv:2612.10999", "arxiv:2612.10513"]);
      await vi.advanceTimersByTimeAsync(5_000);
      const out = await p;
      expect(out["arxiv:2612.08860"].schemaVersion).toBe(PAPER_SCHEMA_VERSION);
      expect(out["arxiv:2612.10999"].schemaVersion).toBe(PAPER_SCHEMA_VERSION);
      expect(out["arxiv:2612.10513"].schemaVersion).toBe(PAPER_SCHEMA_VERSION - 1);
    } finally {
      fetchSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe("blind judge parser", () => {
  it("parses fenced JSON and enforces canonical label mapping", () => {
    const parsed = parseJudgeReply('```json\n{"topic_match":"pass","criteria_match":"pass","rating":4,"label":"wrong","reasoning":"Directly satisfies all criteria."}\n```');
    expect(parsed).toEqual({
      rating: 4,
      label: "FullyM",
      topicMatch: "pass",
      criteriaMatch: "pass",
      reasoning: "Directly satisfies all criteria.",
    });
    expect(parseJudgeReply('{"rating":5,"reasoning":"invalid"}')).toBeNull();
  });
});

describe("published benchmark dataset", () => {
  it("reproduces the published Coverage, F1, and Timing metrics offline", () => {
    const dir = path.resolve(import.meta.dirname, "../data");
    const queries = JSON.parse(fs.readFileSync(path.join(dir, "queries.json"), "utf8")) as (Benchmark & { readAt: number })[];
    const matches = JSON.parse(fs.readFileSync(path.join(dir, "matches.json"), "utf8")) as StoredMatch[];
    const papers = JSON.parse(fs.readFileSync(path.join(dir, "papers.json"), "utf8")) as Record<string, PaperInfo>;
    const judgements = JSON.parse(fs.readFileSync(path.join(dir, "judgements.json"), "utf8")) as PaperJudgement[];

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
      const bJudge: Record<string, PaperJudgement> = {};
      for (const j of judgements) {
        if (j.benchmarkId === q.id) bJudge[j.paper] = j;
      }
      return buildResults(q, reads, papers, q.readAt, bJudge, {
        configured: true,
        model: judgements[0]?.model ?? null,
      });
    });

    const global = buildGlobalResults(perBench, { configured: true, model: judgements[0]?.model ?? null }, queries[0].readAt);
    expect(global.benchmarkCount).toBe(7);
    expect(global.judge.judgedCount).toBe(280);
    expect(global.judge.pooledRelevantCount).toBe(181);

    const byId = Object.fromEntries(global.providers.map((p) => [p.provider, p]));
    expect(Number(((byId.valyu.recall ?? 0) * 100).toFixed(1))).toBe(84.0);
    expect(Number(((byId.valyu.f1 ?? 0) * 100).toFixed(1))).toBe(74.3);
    expect(Math.round((byId.valyu.relevantMedianLatencyMs ?? 0) / 1000)).toBe(56);
    expect(byId.valyu.relevantCounted).toBe(152);

    expect(Number(((byId.exa.recall ?? 0) * 100).toFixed(1))).toBe(29.8);
    expect(Number(((byId.exa.f1 ?? 0) * 100).toFixed(1))).toBe(43.9);
    expect(Math.round((byId.exa.relevantMedianLatencyMs ?? 0) / 60_000)).toBe(4 * 60 + 14);

    expect(Number(((byId.perplexity.recall ?? 0) * 100).toFixed(1))).toBe(16.6);
    expect(Number(((byId.perplexity.f1 ?? 0) * 100).toFixed(1))).toBe(26.5);
    expect(Math.round((byId.perplexity.relevantMedianLatencyMs ?? 0) / 60_000)).toBe(15 * 60 + 45);

    expect(Number(((byId.parallel.recall ?? 0) * 100).toFixed(1))).toBe(9.4);
    expect(Number(((byId.parallel.f1 ?? 0) * 100).toFixed(1))).toBe(16.8);
    expect(Math.round((byId.parallel.relevantMedianLatencyMs ?? 0) / 60_000)).toBe(18 * 60 + 34);
    expect(byId.parallel.relevantCounted).toBe(2);

    expect(Number(((byId.firecrawl.recall ?? 0) * 100).toFixed(1))).toBe(1.4);
    expect(Number(((byId.firecrawl.f1 ?? 0) * 100).toFixed(1))).toBe(2.6);
    expect(Math.round((byId.firecrawl.relevantMedianLatencyMs ?? 0) / 60_000)).toBe(3 * 60 + 8);
  });
});
