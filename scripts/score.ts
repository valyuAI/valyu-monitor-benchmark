import path from "node:path";
import { evaluateDataset, formatDuration, formatPct } from "../src/dataset";

function argValue(flag: string): string | null {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const judgementsArg = argValue("--judgements");
const { global, model } = evaluateDataset({
  judgementsPath: judgementsArg ? path.resolve(judgementsArg) : undefined,
});

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(global, null, 2));
  process.exit(0);
}

console.log(`Valyu Monitor API Benchmark — Offline Evaluation`);
console.log(
  `Benchmarks: ${global.benchmarkCount} | Judged papers: ${global.judge.judgedCount} | Pooled relevant: ${global.judge.pooledRelevantCount} | Judge: ${model ?? "none"}`,
);
console.log("");

const header = [
  "Provider".padEnd(12),
  "Coverage".padStart(10),
  "F1".padStart(8),
  "Median Timing".padStart(15),
  "Timed".padStart(7),
].join("  ");
console.log(header);
console.log("-".repeat(header.length));

for (const p of [...global.providers].sort((a, b) => (b.f1 ?? -1) - (a.f1 ?? -1))) {
  const timing = p.relevantMedianLatencyMs === null ? "—" : formatDuration(p.relevantMedianLatencyMs);
  console.log(
    [
      p.provider.padEnd(12),
      formatPct(p.recall).padStart(10),
      formatPct(p.f1).padStart(8),
      timing.padStart(15),
      String(p.relevantCounted).padStart(7),
    ].join("  "),
  );
}

if (global.valyuLead) {
  console.log("");
  console.log(
    `Valyu head-to-head first-to-alert: ${global.valyuLead.totalValyuFirst}/${global.valyuLead.totalSharedAlerts} (${formatPct(global.valyuLead.overallWinRate)})`,
  );
  for (const v of global.valyuLead.vsProviders) {
    if (v.sharedAlerts === 0) continue;
    console.log(
      `  vs ${v.provider.padEnd(10)}: Valyu first ${v.valyuFirstCount}/${v.sharedAlerts} (${formatPct(v.valyuWinRate)}), median lead ${formatDuration(v.headToHeadMedianLeadMs)}`,
    );
  }
}
