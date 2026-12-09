import type { PaperInfo } from "./types";

const TIMEOUT_MS = 30_000;

const PATTERNS: [RegExp, "arxiv" | "pmid" | "doi"][] = [
  [/arxiv\.org\/(?:abs|pdf|html)\/(\d{4}\.\d{4,5})/gi, "arxiv"],
  [/arxiv\.org\/(?:abs|pdf)\/([a-z][a-z-]+(?:\.[A-Z]{2})?\/\d{7})/gi, "arxiv"],
  [/arxiv[:.\s]+(\d{4}\.\d{4,5})/gi, "arxiv"],
  [/pubmed\.ncbi\.nlm\.nih\.gov\/(\d{5,9})/gi, "pmid"],
  [/ncbi\.nlm\.nih\.gov\/pubmed\/(\d{5,9})/gi, "pmid"],
  [/(10\.1101\/\d{4}\.\d{2}\.\d{2}\.\d{5,})/gi, "doi"],
  [/(10\.26434\/chemrxiv[-\w.]+?)(?=v\d|["'\s<>)]|$)/gi, "doi"],
];

/** Official paper identifiers extracted from URLs: arXiv, PubMed, and bioRxiv/medRxiv/ChemRxiv DOIs. */
export function papersIn(...links: unknown[]): string[] {
  const raw = links.filter(Boolean).map(String).join(" ");
  const keys: string[] = [];
  for (const [pattern, kind] of PATTERNS) {
    for (const m of raw.matchAll(pattern)) {
      const key = `${kind}:${kind === "doi" ? m[1].toLowerCase() : m[1]}`;
      if (!keys.includes(key)) keys.push(key);
    }
  }
  return keys;
}

export function paperUrl(key: string): string {
  const i = key.indexOf(":");
  const kind = key.slice(0, i);
  const id = key.slice(i + 1);
  if (kind === "arxiv") return `https://arxiv.org/abs/${id}`;
  if (kind === "pmid") return `https://pubmed.ncbi.nlm.nih.gov/${id}/`;
  return `https://doi.org/${id}`;
}

export const PAPER_SCHEMA_VERSION = 4;

const ARXIV_HEAD_TIMEOUT_MS = 10_000;
const ARXIV_HEAD_CONCURRENCY = 2;
const ARXIV_HEAD_GAP_MS = 150;
const ARXIV_HEAD_RETRY_MS = 1_500;
const ARXIV_USER_AGENT = "Valyu-Monitor-Benchmark/1.0";
const ARXIV_SKEW_TOLERANCE_MS = 60_000;
/** Only probe /pdf/v1 when /abs/v1 is more than 10h after scheduled 20:00 ET (held paper, holiday, or later /abs HTML rebuild). */
export const ARXIV_ABS_REBUILD_CHECK_MS = 10 * 3_600_000;

/** The instant a wall-clock time in America/New_York was, as epoch ms. PubMed and arXiv's schedule use Eastern time. */
export function easternToEpoch(y: number, mo: number, d: number, h: number, mi: number): number {
  const asUtc = Date.UTC(y, mo - 1, d, h, mi);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(new Date(asUtc));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const shown = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"));
  return asUtc - (shown - asUtc);
}

/**
 * When arXiv publicly announces a v1 submission (https://info.arxiv.org/help/availability.html):
 * submissions before 14:00 ET Mon–Thu are announced at 20:00 ET the same evening; Thu 14:00–Fri 14:00 ET
 * at 20:00 ET Sunday; Fri 14:00–Mon 14:00 ET at 20:00 ET Monday. Announcements are never on Friday or Saturday.
 */
export function arxivAnnouncedAt(submittedMs: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour12: false,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
  }).formatToParts(new Date(submittedMs));
  const val = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const y = Number(val("year"));
  const mo = Number(val("month"));
  const d = Number(val("day"));
  const hour = Number(val("hour")) % 24;
  const wd = val("weekday");

  let addDays = 0;
  if (wd === "Sun") addDays = 1;
  else if (wd === "Sat") addDays = 2;
  else if (wd === "Fri") addDays = hour < 14 ? 2 : 3;
  else if (wd === "Thu") addDays = hour < 14 ? 0 : 3;
  else addDays = hour < 14 ? 0 : 1;

  const target = new Date(Date.UTC(y, mo - 1, d + addDays));
  return easternToEpoch(target.getUTCFullYear(), target.getUTCMonth() + 1, target.getUTCDate(), 20, 0);
}

/**
 * Picks the exact moment arXiv made a v1 paper publicly reachable.
 * arXiv's nightly publishing job starts at 20:00 ET (01:00 UTC) and writes papers sequentially over ~5–6 hours;
 * `/abs/{id}v1`'s `Last-Modified` preserves the exact second v1 went live even after v2 revisions, while
 * `/pdf/{id}v1` catches rare cases where `/abs/v1` HTML was regenerated later without ever trusting a pre-announcement PDF.
 */
export function pickArxivPublishedAt(
  scheduledMs: number,
  absLastModifiedMs: number | null,
  pdfLastModifiedMs: number | null,
): number {
  const floor = scheduledMs - ARXIV_SKEW_TOLERANCE_MS;
  const validAbs = absLastModifiedMs !== null && Number.isFinite(absLastModifiedMs) && absLastModifiedMs >= floor;
  const validPdf = pdfLastModifiedMs !== null && Number.isFinite(pdfLastModifiedMs) && pdfLastModifiedMs >= floor;
  if (validAbs) {
    if (absLastModifiedMs > scheduledMs + ARXIV_ABS_REBUILD_CHECK_MS && validPdf && pdfLastModifiedMs < absLastModifiedMs) {
      return pdfLastModifiedMs;
    }
    return absLastModifiedMs;
  }
  return validPdf ? pdfLastModifiedMs : scheduledMs;
}

export interface HeadResult {
  ms: number | null;
  settled: boolean;
}

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function headLastModified(url: string): Promise<HeadResult> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        method: "HEAD",
        headers: { "User-Agent": ARXIV_USER_AGENT },
        signal: AbortSignal.timeout(ARXIV_HEAD_TIMEOUT_MS),
      });
      if (res.status === 429 || res.status >= 500) {
        if (attempt === 0) {
          const retryAfter = Number(res.headers.get("retry-after"));
          const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 3_000) : ARXIV_HEAD_RETRY_MS;
          await delay(waitMs);
          continue;
        }
        return { ms: null, settled: false };
      }
      if (res.status === 404 || res.status === 410) return { ms: null, settled: true };
      if (!res.ok) return { ms: null, settled: false };
      const raw = res.headers.get("last-modified");
      const parsed = raw ? Date.parse(raw) : NaN;
      return Number.isFinite(parsed) ? { ms: parsed, settled: true } : { ms: null, settled: false };
    } catch {
      return { ms: null, settled: false };
    }
  }
  return { ms: null, settled: false };
}

const tagInt = (xml: string, tag: string) => Number(xml.match(new RegExp(`<${tag}>(\\d+)</${tag}>`))?.[1] ?? 0);
const decodeXml = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
const squash = (s?: string) => (s ? decodeXml(s.replace(/\s+/g, " ").trim()) || null : null);

async function text(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "User-Agent": ARXIV_USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${res.status}`);
  return res.text();
}

export async function resolvePublished(keys: string[]): Promise<Record<string, PaperInfo>> {
  const out: Record<string, PaperInfo> = {};
  const now = Date.now();

  const arxiv = keys.filter((k) => k.startsWith("arxiv:")).map((k) => k.slice(6));
  const resolvedArxiv: { id: string; key: string; scheduled: number }[] = [];
  for (let i = 0; i < arxiv.length; i += 50) {
    if (i > 0) await delay(500);
    try {
      const ids = arxiv.slice(i, i + 50);
      const xml = await text(`https://export.arxiv.org/api/query?id_list=${ids.map(encodeURIComponent).join(",")}&max_results=${ids.length}`);
      for (const entry of xml.split("<entry>").slice(1)) {
        const id = entry.match(/arxiv\.org\/abs\/(\d{4}\.\d{4,5}|[a-z][a-z-]+(?:\.[A-Z]{2})?\/\d{7})/i)?.[1];
        const submittedRaw = entry.match(/<published>([^<]+)<\/published>/)?.[1];
        const submittedAt = submittedRaw ? Date.parse(submittedRaw) : NaN;
        if (id && Number.isFinite(submittedAt)) {
          const key = `arxiv:${id}`;
          const scheduled = arxivAnnouncedAt(submittedAt);
          out[key] = {
            key,
            publishedAt: scheduled,
            submittedAt,
            precision: "exact",
            title: squash(entry.match(/<title>([\s\S]*?)<\/title>/)?.[1]),
            abstract: squash(entry.match(/<summary>([\s\S]*?)<\/summary>/)?.[1]),
            schemaVersion: PAPER_SCHEMA_VERSION,
            checkedAt: now,
          };
          resolvedArxiv.push({ id, key, scheduled });
        }
      }
    } catch {
      // transient network/API failure
    }
  }

  if (resolvedArxiv.length) {
    let cursor = 0;
    const workerCount = Math.min(ARXIV_HEAD_CONCURRENCY, resolvedArxiv.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        let handled = 0;
        while (cursor < resolvedArxiv.length) {
          const item = resolvedArxiv[cursor++];
          if (handled > 0) await delay(ARXIV_HEAD_GAP_MS);
          handled++;
          const abs = await headLastModified(`https://arxiv.org/abs/${item.id}v1`);
          const needsPdfCheck = abs.ms !== null && abs.ms > item.scheduled + ARXIV_ABS_REBUILD_CHECK_MS;
          const pdf = needsPdfCheck ? await headLastModified(`https://arxiv.org/pdf/${item.id}v1`) : { ms: null, settled: true };
          out[item.key].publishedAt = pickArxivPublishedAt(item.scheduled, abs.ms, pdf.ms);
          if (!abs.settled || !pdf.settled) {
            out[item.key].schemaVersion = PAPER_SCHEMA_VERSION - 1;
          }
        }
      }),
    );
  }

  const pmids = keys.filter((k) => k.startsWith("pmid:")).map((k) => k.slice(5));
  for (let i = 0; i < pmids.length; i += 50) {
    try {
      const xml = await text(`https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=${pmids.slice(i, i + 50).join(",")}&retmode=xml`);
      for (const article of xml.split("<PubmedArticle>").slice(1)) {
        const pmid = article.match(/<PMID[^>]*>(\d+)<\/PMID>/)?.[1];
        const block = article.match(/<PubMedPubDate PubStatus="pubmed">([\s\S]*?)<\/PubMedPubDate>/)?.[1];
        if (!pmid || !block) continue;
        const timed = block.includes("<Hour>");
        const absParts = [...article.matchAll(/<AbstractText[^>]*>([\s\S]*?)<\/AbstractText>/g)]
          .map((m) => m[1].replace(/<[^>]+>/g, ""))
          .filter(Boolean);
        out[`pmid:${pmid}`] = {
          key: `pmid:${pmid}`,
          publishedAt: easternToEpoch(tagInt(block, "Year"), tagInt(block, "Month"), tagInt(block, "Day"), tagInt(block, "Hour"), tagInt(block, "Minute")),
          precision: timed ? "minute" : "day",
          title: squash(article.match(/<ArticleTitle[^>]*>([\s\S]*?)<\/ArticleTitle>/)?.[1]?.replace(/<[^>]+>/g, "")),
          abstract: absParts.length ? squash(absParts.join(" ")) : null,
          schemaVersion: PAPER_SCHEMA_VERSION,
          checkedAt: now,
        };
      }
    } catch {
      // transient network/API failure
    }
  }

  for (const key of keys.filter((k) => k.startsWith("doi:10.1101/"))) {
    for (const server of ["biorxiv", "medrxiv"]) {
      try {
        const rows = (JSON.parse(await text(`https://api.biorxiv.org/details/${server}/${key.slice(4)}`)) as { collection?: { date: string; title?: string; abstract?: string }[] }).collection ?? [];
        if (rows.length) {
          out[key] = {
            key,
            publishedAt: Date.parse(`${rows[0].date}T00:00:00Z`),
            precision: "day",
            title: squash(rows[0].title),
            abstract: squash(rows[0].abstract),
            schemaVersion: PAPER_SCHEMA_VERSION,
            checkedAt: now,
          };
          break;
        }
      } catch {
        // try the other server
      }
    }
  }

  for (const key of keys) out[key] ??= { key, publishedAt: null, precision: null, title: null, abstract: null, schemaVersion: PAPER_SCHEMA_VERSION, checkedAt: now };
  return out;
}
