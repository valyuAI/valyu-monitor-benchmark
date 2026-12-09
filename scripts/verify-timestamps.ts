import fs from "node:fs";
import path from "node:path";
import { ARXIV_ABS_REBUILD_CHECK_MS, arxivAnnouncedAt, headLastModified, pickArxivPublishedAt } from "../src/papers";
import type { PaperInfo } from "../src/types";

const DATA_DIR = path.resolve(import.meta.dirname, "../data");
const papers = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "papers.json"), "utf8")) as Record<string, PaperInfo>;

const allFlag = process.argv.includes("--all");
const limitIdx = process.argv.indexOf("--limit");
const limit = allFlag ? Infinity : limitIdx >= 0 ? Math.max(1, Number(process.argv[limitIdx + 1]) || 25) : 25;

const arxivPapers = Object.values(papers)
  .filter((p) => p.key.startsWith("arxiv:") && p.publishedAt !== null && p.submittedAt != null)
  .slice(0, limit);

console.log(`Verifying ${arxivPapers.length} arXiv v1 publish timestamps live against arxiv.org...`);

let exact = 0;
let drifted = 0;
let transient = 0;

for (let i = 0; i < arxivPapers.length; i++) {
  if (i > 0) await new Promise((r) => setTimeout(r, 200));
  const p = arxivPapers[i];
  const id = p.key.slice(6);
  const scheduled = arxivAnnouncedAt(p.submittedAt!);
  const abs = await headLastModified(`https://arxiv.org/abs/${id}v1`);
  if (!abs.settled) {
    transient++;
    continue;
  }
  const needsPdf = abs.ms !== null && abs.ms > scheduled + ARXIV_ABS_REBUILD_CHECK_MS;
  const pdf = needsPdf ? await headLastModified(`https://arxiv.org/pdf/${id}v1`) : { ms: null, settled: true };
  if (!pdf.settled) {
    transient++;
    continue;
  }
  const live = pickArxivPublishedAt(scheduled, abs.ms, pdf.ms);
  if (live === p.publishedAt) {
    exact++;
  } else {
    drifted++;
    console.log(
      `  DIFF ${p.key}: dataset=${new Date(p.publishedAt!).toISOString()} live=${new Date(live).toISOString()}`,
    );
  }
}

console.log(`Done: ${exact} exact matches, ${drifted} diffs, ${transient} transient/rate-limited.`);
if (drifted > 0) process.exitCode = 1;
