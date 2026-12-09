import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluateDataset, formatDuration, formatPct } from "../src/dataset";
import type { GlobalProviderSummary, GlobalResults } from "../src/types";

const ROOT = path.resolve(import.meta.dirname, "..");
const ASSETS_JSON = path.join(import.meta.dirname, "chart-assets.json");
const PNG_OUT = path.join(ROOT, "assets/benchmark.png");
const README_PATH = path.join(ROOT, "README.md");

const PLOT_HEIGHT = 368;

interface ChartAssets {
  style: string;
  wordmark: string;
  logos: Record<string, { bleed: boolean; src: string; label: string }>;
}

const assets = JSON.parse(fs.readFileSync(ASSETS_JSON, "utf8")) as ChartAssets;

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function providerLabel(id: string): string {
  return assets.logos[id]?.label ?? id;
}

function renderBarCol(opts: {
  provider: string;
  valueLabel: string;
  subLabel?: string;
  heightPx: number;
}): string {
  const isValyu = opts.provider === "valyu";
  const logo = assets.logos[opts.provider];
  const barHtml =
    opts.heightPx > 0
      ? `<div class="bar ${isValyu ? "is-valyu" : "is-other"}" style="height: ${opts.heightPx.toFixed(1)}px;"></div>`
      : "";
  const subHtml = opts.subLabel ? `<div class="sub">${esc(opts.subLabel)}</div>` : "";
  const chipClass = logo?.bleed ? "logo-chip bleed" : "logo-chip";
  const imgHtml = logo ? `<img src="${logo.src}" alt="${esc(logo.label)}" />` : "";
  return `
              <div class="bar-col">
                <div class="bar-slot" style="height: ${PLOT_HEIGHT}px;">
                  <div class="bar-label">
                    <div class="val${isValyu ? " is-valyu" : ""}">${esc(opts.valueLabel)}</div>
                    ${subHtml}
                  </div>
                  ${barHtml}
                </div>
                <div class="x-provider">
                  <div class="${chipClass}">${imgHtml}</div>
                  <div class="prov-name${isValyu ? " is-valyu" : ""}">${esc(providerLabel(opts.provider))}</div>
                </div>
              </div>`;
}

function renderPanel(opts: {
  title: string;
  subtitle: string;
  ticks: { label: string; fraction: number }[];
  cols: string[];
}): string {
  const gridHtml = opts.ticks
    .map(
      (t, i) =>
        `<div class="grid-line${i === 0 ? " zero" : ""}" style="bottom: ${(t.fraction * PLOT_HEIGHT).toFixed(1)}px;"><span class="y-tick">${esc(t.label)}</span></div>`,
    )
    .join("");
  return `
          <div class="panel">
            <div class="panel-header">
              <div class="panel-title">${esc(opts.title)}</div>
              <div class="panel-sub">${esc(opts.subtitle)}</div>
            </div>
            <div class="chart-area">
              <div class="plot-area" style="height: ${PLOT_HEIGHT}px;">
                ${gridHtml}
              </div>
              <div class="bars-row">
                ${opts.cols.join("\n")}
              </div>
            </div>
          </div>`;
}

export function buildChartHtml(global: GlobalResults): string {
  const pctTicks = [
    { label: "0%", fraction: 0 },
    { label: "25%", fraction: 0.25 },
    { label: "50%", fraction: 0.5 },
    { label: "75%", fraction: 0.75 },
    { label: "100%", fraction: 1 },
  ];

  const byCoverage = [...global.providers].sort((a, b) => (b.recall ?? -1) - (a.recall ?? -1));
  const coveragePanel = renderPanel({
    title: "Coverage",
    subtitle: "% of relevant papers found",
    ticks: pctTicks,
    cols: byCoverage.map((p) =>
      renderBarCol({
        provider: p.provider,
        valueLabel: formatPct(p.recall),
        heightPx: p.recall !== null ? Math.max(4, p.recall * PLOT_HEIGHT) : 0,
      }),
    ),
  });

  const byF1 = [...global.providers].sort((a, b) => (b.f1 ?? -1) - (a.f1 ?? -1));
  const f1Panel = renderPanel({
    title: "Overall Quality (F1)",
    subtitle: "Coverage & precision combined",
    ticks: pctTicks,
    cols: byF1.map((p) =>
      renderBarCol({
        provider: p.provider,
        valueLabel: formatPct(p.f1),
        heightPx: p.f1 !== null ? Math.max(4, p.f1 * PLOT_HEIGHT) : 0,
      }),
    ),
  });

  const byTiming = [...global.providers].sort((a, b) => {
    const aMs = a.relevantMedianLatencyMs ?? Infinity;
    const bMs = b.relevantMedianLatencyMs ?? Infinity;
    return aMs - bMs;
  });
  const maxMs = Math.max(0, ...byTiming.map((p) => p.relevantMedianLatencyMs ?? 0));
  const maxHours = Math.max(20, Math.ceil(maxMs / 3_600_000 / 5) * 5);
  const stepHours = maxHours / 4;
  const timingTicks = [0, 1, 2, 3, 4].map((i) => ({
    label: i === 0 ? "0" : `${Math.round(i * stepHours)}h`,
    fraction: i / 4,
  }));
  const maxAxisMs = maxHours * 3_600_000;

  const timingPanel = renderPanel({
    title: "Timing",
    subtitle: "Median time to alert",
    ticks: timingTicks,
    cols: byTiming.map((p: GlobalProviderSummary) => {
      if (p.relevantMedianLatencyMs === null) {
        return renderBarCol({
          provider: p.provider,
          valueLabel: "—",
          heightPx: 0,
        });
      }
      const n = p.relevantCounted;
      return renderBarCol({
        provider: p.provider,
        valueLabel: formatDuration(p.relevantMedianLatencyMs),
        subLabel: `${n} ${n === 1 ? "paper" : "papers"}`,
        heightPx: Math.max(4, Math.min(1, p.relevantMedianLatencyMs / maxAxisMs) * PLOT_HEIGHT),
      });
    }),
  });

  const subtitle = `${global.benchmarkCount} live research queries across arXiv, PubMed, bioRxiv, medRxiv &amp; ChemRxiv &middot; ${global.judge.judgedCount} papers judged blind`;

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${assets.style}
</style>
</head>
<body>
<div class="canvas">
  <div class="top">
    <div>
      <div class="wordmark">${assets.wordmark}</div>
      <h1>Monitor API Benchmark</h1>
      <p class="subtitle">${subtitle}</p>
    </div>
  </div>
  <div class="body-wrap">
    <div class="matrix">
      ${coveragePanel}
      ${f1Panel}
      ${timingPanel}
    </div>
  </div>
</div>
</body>
</html>`;
}

export function buildReadmeResultsBlock(global: GlobalResults, model: string | null): string {
  const sorted = [...global.providers].sort((a, b) => (b.f1 ?? -1) - (a.f1 ?? -1));
  const rows = sorted.map((p) => {
    const isValyu = p.provider === "valyu";
    const name = `**${providerLabel(p.provider)}**`;
    const cov = isValyu ? `**${formatPct(p.recall)}**` : formatPct(p.recall);
    const f1 = isValyu ? `**${formatPct(p.f1)}**` : formatPct(p.f1);
    const timing =
      p.relevantMedianLatencyMs === null
        ? "—"
        : isValyu
          ? `**${formatDuration(p.relevantMedianLatencyMs)}**`
          : formatDuration(p.relevantMedianLatencyMs);
    return `| ${name} | ${cov} | ${f1} | ${timing} |`;
  });

  const leadParts: string[] = [];
  if (global.valyuLead) {
    for (const v of global.valyuLead.vsProviders) {
      if (v.sharedAlerts === 0) continue;
      const pct = v.valyuWinRate !== null ? `${Math.round(v.valyuWinRate * 100) === v.valyuWinRate * 100 ? `${v.valyuWinRate * 100}%` : formatPct(v.valyuWinRate)}` : "—";
      leadParts.push(`**${v.valyuFirstCount} / ${v.sharedAlerts} (${pct})** ahead of ${providerLabel(v.provider)} (median lead **${formatDuration(v.headToHeadMedianLeadMs)}**)`);
    }
  }

  const h2hLine =
    global.valyuLead && global.valyuLead.totalSharedAlerts > 0
      ? `\n- **Head-to-head speed:** On papers alerted by both Valyu and a competitor, Valyu alerted first on **${global.valyuLead.totalValyuFirst} / ${global.valyuLead.totalSharedAlerts} shared alerts (${formatPct(global.valyuLead.overallWinRate)})**${leadParts.length ? ` — ${leadParts.join(" and ")}` : ""}.`
      : "";

  const modelPart = model ? ` (\`${model}\`)` : "";
  return [
    `${global.benchmarkCount} live research queries across arXiv, PubMed, bioRxiv, medRxiv, and ChemRxiv · **${global.judge.judgedCount} papers judged blind**${modelPart} · **${global.judge.pooledRelevantCount} pooled relevant papers**.`,
    "",
    "| Provider | Coverage | Overall Quality (F1) | Timing (Median) |",
    "| --- | ---: | ---: | ---: |",
    ...rows,
    h2hLine,
  ]
    .join("\n")
    .trimEnd();
}

function findChrome(): string {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter((x): x is string => Boolean(x));

  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  throw new Error(
    "Could not find Chrome/Chromium to render assets/benchmark.png. Set CHROME_PATH or install Chrome/Chromium.",
  );
}

function updateReadme(block: string): boolean {
  const startMarker = "<!-- RESULTS:START -->";
  const endMarker = "<!-- RESULTS:END -->";
  const current = fs.readFileSync(README_PATH, "utf8");
  const start = current.indexOf(startMarker);
  const end = current.indexOf(endMarker);
  if (start < 0 || end <= start) {
    throw new Error(`README.md is missing ${startMarker} ... ${endMarker} markers.`);
  }
  const next = `${current.slice(0, start + startMarker.length)}\n${block}\n${current.slice(end)}`;
  if (next === current) return false;
  fs.writeFileSync(README_PATH, next);
  return true;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { global, model } = evaluateDataset();
  const html = buildChartHtml(global);
  const tmpHtml = path.join(os.tmpdir(), `valyu-monitor-benchmark-${process.pid}.html`);
  fs.writeFileSync(tmpHtml, html);

  try {
    if (!process.argv.includes("--skip-png")) {
      const chrome = findChrome();
      fs.mkdirSync(path.dirname(PNG_OUT), { recursive: true });
      execFileSync(
        chrome,
        [
          "--headless=new",
          "--disable-gpu",
          "--no-sandbox",
          "--hide-scrollbars",
          "--force-device-scale-factor=2",
          "--window-size=1600,860",
          `--screenshot=${PNG_OUT}`,
          `file://${tmpHtml}`,
        ],
        { stdio: "pipe" },
      );
      console.log(`Rendered ${path.relative(ROOT, PNG_OUT)} (${fs.statSync(PNG_OUT).size} bytes)`);
    }
  } finally {
    fs.rmSync(tmpHtml, { force: true });
  }

  const readmeChanged = updateReadme(buildReadmeResultsBlock(global, model));
  console.log(readmeChanged ? "Updated README.md results block." : "README.md results block already up to date.");
}
