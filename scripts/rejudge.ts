import fs from "node:fs";
import path from "node:path";
import { getJudgeConfig, judgePapers } from "../src/judge";
import type { Benchmark, PaperInfo, PaperJudgement } from "../src/types";

const DATA_DIR = path.resolve(import.meta.dirname, "../data");

function argValue(flag: string): string | null {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const modelArg = argValue("--model");
const config = getJudgeConfig(modelArg);
if (!config) {
  console.error("Set OPENAI_API_KEY (with optional OPENAI_BASE_URL & JUDGE_MODEL) or AI_GATEWAY_API_KEY before running rejudge.");
  process.exit(1);
}

const queries = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "queries.json"), "utf8")) as Benchmark[];
const papers = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "papers.json"), "utf8")) as Record<string, PaperInfo>;
const baseline = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "judgements.json"), "utf8")) as PaperJudgement[];

const byBench = new Map<string, string[]>();
for (const j of baseline) {
  const list = byBench.get(j.benchmarkId) ?? [];
  list.push(j.paper);
  byBench.set(j.benchmarkId, list);
}

console.log(`Re-judging ${baseline.length} papers blindly with ${config.model} via ${config.baseUrl}...`);
const allJudgements: PaperJudgement[] = [];
const allErrors: { benchmarkId: string; paper: string; error: string }[] = [];

for (const q of queries) {
  const keys = byBench.get(q.id) ?? [];
  if (!keys.length) continue;
  const inputs = keys.map((k) => ({
    paper: k,
    title: papers[k]?.title ?? null,
    abstract: papers[k]?.abstract ?? null,
    publishedAt: papers[k]?.publishedAt ?? null,
  }));
  const { judgements, errors } = await judgePapers(q.id, q.query, inputs, config);
  allJudgements.push(...judgements);
  for (const e of errors) allErrors.push({ benchmarkId: q.id, ...e });
  console.log(`  ${q.id}: ${judgements.length}/${keys.length} judged (${errors.length} errors)`);
}

const safeModel = config.model.replace(/[^a-z0-9._-]+/gi, "_");
const outPath = argValue("--out") ?? path.resolve(process.cwd(), `rejudge-${safeModel}.json`);
fs.writeFileSync(outPath, JSON.stringify(allJudgements, null, 2));
console.log(`\nSaved ${allJudgements.length} judgements to ${outPath} (${allErrors.length} errors).`);
console.log(`Run: npm run score -- --judgements ${path.basename(outPath)}`);
