import { relative } from 'path'
import { Marked } from 'marked'
import type { buildAggregateResult } from './report.js'
import type { RunRecord } from './runner.js'

type Aggregate = ReturnType<typeof buildAggregateResult>
type CaseJson = Aggregate['cases'][number]

export type HtmlReportOptions = {
  /** --judge-model as given; the meta line says "judge default" without it. */
  judgeModel?: string
  /** Overrides the suite start time shown in the header. */
  generatedAt?: Date
  /** The plugin location shown in the meta line; defaults to its path relative to the cwd. */
  rootLabel?: string
}

// Style and script are official 2.1.332's, so the report reads the same.
const STYLE = `:root{--plane:#f9f9f7;--surface:#fcfcfb;--ink:#0b0b0b;--ink-2:#52514e;--ink-3:#6b6a64;--hairline:rgba(11,11,11,.10);--grid:#e1e0d9;--inset:rgba(11,11,11,.04);--accent:#2a78d6;--base-fill:#6b6a64;--delta-good:#006300;--good:#067d06;--warning:#8a6100;--critical:#d03b3b;
  color-scheme:light dark;
}
@media (prefers-color-scheme:dark){:root{--plane:#0d0d0d;--surface:#1a1a19;--ink:#ffffff;--ink-2:#c3c2b7;--ink-3:#898781;--hairline:rgba(255,255,255,.10);--grid:#2c2c2a;--inset:rgba(255,255,255,.05);--accent:#3987e5;--base-fill:#898781;--delta-good:#0ca30c;--good:#0ca30c;--warning:#fab219;--critical:#e06c6c;color-scheme:dark}}
:root[data-theme="dark"]{--plane:#0d0d0d;--surface:#1a1a19;--ink:#ffffff;--ink-2:#c3c2b7;--ink-3:#898781;--hairline:rgba(255,255,255,.10);--grid:#2c2c2a;--inset:rgba(255,255,255,.05);--accent:#3987e5;--base-fill:#898781;--delta-good:#0ca30c;--good:#0ca30c;--warning:#fab219;--critical:#e06c6c;color-scheme:dark}
:root[data-theme="light"]{--plane:#f9f9f7;--surface:#fcfcfb;--ink:#0b0b0b;--ink-2:#52514e;--ink-3:#6b6a64;--hairline:rgba(11,11,11,.10);--grid:#e1e0d9;--inset:rgba(11,11,11,.04);--accent:#2a78d6;--base-fill:#6b6a64;--delta-good:#006300;--good:#067d06;--warning:#8a6100;--critical:#d03b3b;color-scheme:light}
*{box-sizing:border-box}
body{margin:0;background:var(--plane);color:var(--ink);
  font:14px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;
  -webkit-text-size-adjust:100%}
.wrap{max-width:880px;margin:0 auto;padding:40px 24px 64px;display:flex;flex-direction:column;gap:20px}
.eyebrow{font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-3)}
header h1{margin:2px 0 0;font-size:24px;font-weight:600;line-height:1.25;text-wrap:balance}
.meta{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:8px;color:var(--ink-2);font-size:13px}
.meta .num{font-variant-numeric:tabular-nums lining-nums}
.banner{display:flex;align-items:center;gap:8px;padding:10px 14px;border-radius:8px;
  border:1px solid var(--hairline);background:var(--surface);font-size:13px}
.banner .chip-warn{color:var(--warning);font-weight:600}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
.tile{background:var(--surface);border:1px solid var(--hairline);border-radius:10px;padding:14px 16px;
  display:flex;flex-direction:column;gap:4px}
.tile .label{font-size:11px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--ink-3)}
.tile .value{font-size:26px;font-weight:600;font-variant-numeric:tabular-nums lining-nums;line-height:1.1}
.tile.hero .value{font-family:Georgia,"Times New Roman",serif;font-weight:400;font-size:48px}
.tile .sub{font-size:12px;color:var(--ink-2);font-variant-numeric:tabular-nums}
.tile .value.delta-pos{color:var(--delta-good)}
.tile .value.delta-neg{color:var(--critical)}
.toolbar{display:flex;gap:8px;justify-content:flex-end}
.toolbar button{font:12px system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--ink-2);
  background:var(--surface);border:1px solid var(--hairline);border-radius:6px;padding:4px 10px;cursor:pointer}
.toolbar button:hover{color:var(--ink)}
.toolbar button:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.case{background:var(--surface);border:1px solid var(--hairline);border-radius:10px;padding:18px 20px;
  display:flex;flex-direction:column;gap:10px}
.case-regressed{border-left:3px solid var(--critical)}
.verdict{margin:6px 0 0;font-size:15px}
.verdict .delta{font-size:15px}
.flag{font-size:11px;font-weight:600;color:var(--warning);white-space:nowrap}
.star{color:var(--warning);font-size:.45em;vertical-align:super;line-height:0;cursor:help}
.legend summary{cursor:pointer;font-size:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--ink-2)}
.legend-list{margin:8px 0 0;padding-left:20px;display:flex;flex-direction:column;gap:5px;font-size:13px;color:var(--ink-2)}
.case-head{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
.case-head h2{margin:0;font-size:16px;font-weight:600}
.case-head .spacer{flex:1}
.case-score{font-size:15px;font-weight:600}
.mono{font:12px "SF Mono",ui-monospace,Menlo,Consolas,monospace}
.num{font-variant-numeric:tabular-nums lining-nums}
.muted{color:var(--ink-3);font-size:12px}
.meter{display:inline-block;position:relative;width:120px;height:6px;border-radius:4px;background:var(--grid);
  vertical-align:middle}
.meter>span{display:block;height:100%;border-radius:4px;max-width:100%}
.meter .tick{position:absolute;top:-2px;bottom:-2px;width:2px;background:var(--ink-3);border-radius:1px}
.m-accent>span{background:var(--accent)}
.m-base>span{background:var(--base-fill)}
.delta{font-size:12px;font-weight:600;font-variant-numeric:tabular-nums}
.delta-pos{color:var(--delta-good)}
.delta-neg{color:var(--critical)}
.delta-zero{color:var(--ink-3)}
details.section{border-top:1px solid var(--grid);padding-top:10px}
details.section>summary{cursor:pointer;font-size:12px;font-weight:600;letter-spacing:.04em;
  text-transform:uppercase;color:var(--ink-2);list-style-position:outside;margin-left:2px}
details.section>summary:hover{color:var(--ink)}
details.section[open]>summary{margin-bottom:8px}
.md{display:flex;flex-direction:column;gap:8px;background:var(--inset);border-radius:8px;
  padding:12px 14px;overflow-wrap:break-word}
.md>:first-child{margin-top:0}
.md h1,.md h2,.md h3,.md h4,.md h5,.md h6{margin:4px 0 0;font-size:1em;font-weight:600;line-height:1.3}
.md p,.md ul,.md ol,.md blockquote,.md table,.md pre,.md hr{margin:0}
.md ul,.md ol{display:flex;flex-direction:column;gap:4px;padding-left:20px}
.md blockquote{border-left:2px solid var(--hairline);padding-left:10px;color:var(--ink-2)}
.md :not(pre)>code{background:var(--inset);padding:1px 4px;border-radius:4px;
  font:.92em "SF Mono",ui-monospace,Menlo,Consolas,monospace}
.md pre{background:var(--inset);border:1px solid var(--hairline);padding:10px 12px;border-radius:6px;
  overflow-x:auto;font:12px/1.5 "SF Mono",ui-monospace,Menlo,Consolas,monospace}
.md pre code{background:none;padding:0;font:inherit}
.md table{width:100%;border-collapse:collapse}
.md th,.md td{padding:5px 8px;text-align:left;vertical-align:top;border-bottom:1px solid var(--grid)}
.md th{font-weight:600;color:var(--ink-2)}
.md a{color:var(--accent);text-decoration:none}
.md a:hover{text-decoration:underline}
.grader-def{display:flex;flex-direction:column;gap:6px;padding:8px 0}
.grader-def+.grader-def{border-top:1px solid var(--grid)}
.grader-def-head{display:flex;align-items:baseline;gap:8px}
.grader-name{font:13px "SF Mono",ui-monospace,Menlo,Consolas,monospace;font-weight:600}
.badge{font-size:10px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--ink-2);
  border:1px solid var(--hairline);border-radius:999px;padding:1px 8px}
.config{display:flex;flex-direction:column;gap:2px;background:var(--inset);border-radius:8px;padding:10px 14px}
.config code{font:12px "SF Mono",ui-monospace,Menlo,Consolas,monospace;overflow-wrap:anywhere}
.arm{display:flex;flex-direction:column;gap:8px;padding:6px 0}
.arm+.arm{border-top:1px dashed var(--grid);margin-top:4px;padding-top:12px}
.arm-head{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
.arm-label{font-size:13px;font-weight:600}
.run{border:1px solid var(--grid);border-radius:8px;padding:10px 12px;display:flex;flex-direction:column;gap:8px}
.run-head{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
.run-title{font-size:12px;font-weight:600;color:var(--ink-2)}
.run-error .explanation{color:var(--ink-2)}
.note{font-size:12px;color:var(--ink-2)}
.graders{display:flex;flex-direction:column;gap:4px}
details.grader{border-radius:6px}
details.grader>summary{cursor:pointer;display:flex;align-items:baseline;gap:8px;padding:3px 4px;
  border-radius:6px;list-style:none}
details.grader>summary::-webkit-details-marker{display:none}
details.grader>summary::before{content:'▸';font-size:10px;color:var(--ink-3);flex:none;
  transition:transform .12s ease}
details.grader[open]>summary::before{transform:rotate(90deg)}
details.grader>summary:hover{background:var(--inset)}
details.grader>summary:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.grader-body{padding:6px 8px 8px 24px;display:flex;flex-direction:column;gap:6px}
.chip{font-size:11px;font-weight:600;border-radius:999px;padding:1px 8px;white-space:nowrap}
.chip-pass{color:var(--good);border:1px solid currentColor}
.chip-fail{color:var(--critical);border:1px solid currentColor}
.chip.chip-warn{color:var(--warning);border:1px solid currentColor}
.explanation{margin:0;font-size:13px;color:var(--ink-2);white-space:pre-wrap;overflow-wrap:break-word}
.kv{display:flex;gap:8px;font-size:12px;color:var(--ink-3)}
.votes{font-variant-numeric:tabular-nums;letter-spacing:.1em}
pre.evidence{margin:0;background:var(--inset);border:1px solid var(--hairline);border-radius:6px;
  padding:8px 10px;overflow-x:auto;max-height:320px;
  font:12px/1.5 "SF Mono",ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap;overflow-wrap:break-word}
footer{color:var(--ink-3);font-size:12px;text-align:center;padding-top:8px}
@media (prefers-reduced-motion:no-preference){
  details.grader>summary,.toolbar button{transition:background .12s ease,color .12s ease}
}
@media (prefers-reduced-motion:reduce){
  details.grader>summary::before{transition:none}
}
@media print{
  :root,:root[data-theme="dark"],:root[data-theme="light"]{--plane:#f9f9f7;--surface:#fcfcfb;--ink:#0b0b0b;--ink-2:#52514e;--ink-3:#6b6a64;--hairline:rgba(11,11,11,.10);--grid:#e1e0d9;--inset:rgba(11,11,11,.04);--accent:#2a78d6;--base-fill:#6b6a64;--delta-good:#006300;--good:#067d06;--warning:#8a6100;--critical:#d03b3b;color-scheme:light}
  body{background:#fff}
  .toolbar{display:none}
  .case,.run,.grader-def{break-inside:avoid}
  pre.evidence{max-height:none}
}
`

const SCRIPT = `document.addEventListener('DOMContentLoaded',function(){
  var bar=document.querySelector('.toolbar');
  if(!bar)return;
  bar.addEventListener('click',function(e){
    var b=e.target&&e.target.closest('button');
    if(!b)return;
    var open=b.dataset.act==='expand';
    document.querySelectorAll('details.section, details.grader').forEach(function(d){d.open=open});
  });
});
// Collapsed details vanish from print/PDF; these pages are share artifacts.
window.addEventListener('beforeprint',function(){
  document.querySelectorAll('details').forEach(function(d){
    if(!d.open){d.dataset.printOpened='1';d.open=true}
  });
});
window.addEventListener('afterprint',function(){
  document.querySelectorAll('details[data-print-opened]').forEach(function(d){
    d.open=false;delete d.dataset.printOpened;
  });
});
`

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

const SAFE_HREF = /^(https?:|mailto:|#|\/|\.|[^:]*$)/i

// Prompts and criteria come from the plugin's suite: raw HTML is shown as text, and links keep safe schemes only.
const markdown = new Marked({
  async: false,
  gfm: true,
  renderer: {
    html: ({ text }) => escapeHtml(text),
    link({ href, title, tokens }) {
      const label = this.parser.parseInline(tokens)
      if (!SAFE_HREF.test(href)) return label
      return `<a href="${escapeHtml(href)}"${title ? ` title="${escapeHtml(title)}"` : ''}>${label}</a>`
    },
    image: ({ text }) => escapeHtml(text),
  },
})

const renderMarkdown = (text: string) => markdown.parse(text) as string

/** `50%`, `33.3%`: whole numbers without decimals. */
function percent(fraction: number): string {
  const value = Math.round(fraction * 1000) / 10
  return `${Number.isInteger(value) ? value : value.toFixed(1)}%`
}

const width = (fraction: number) => `${(Math.max(0, Math.min(1, fraction)) * 100).toFixed(1)}%`
const money = (usd: number) => `$${usd.toFixed(2)}`
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

function deltaClass(delta: number): string {
  const points = Math.round(delta * 1000) / 10
  return points > 0 ? 'delta-pos' : points < 0 ? 'delta-neg' : 'delta-zero'
}

/** `· 0.0 pts`, `▲ +12.5 pts`, `▼ −12.5 pts`. */
function deltaText(delta: number): string {
  const points = (Math.abs(delta) * 100).toFixed(1)
  const cls = deltaClass(delta)
  if (cls === 'delta-zero') return `· ${points} pts`
  return cls === 'delta-pos' ? `▲ +${points} pts` : `▼ −${points} pts`
}

const deltaSpan = (delta: number) => `<span class="delta ${deltaClass(delta)}">${deltaText(delta)}</span>`

function meter(fraction: number, kind: 'm-accent' | 'm-base', tick?: number): string {
  const tickMark = tick === undefined ? '' : `<i class="tick" style="left:${width(tick)}"></i>`
  return `<span class="meter ${kind}" aria-hidden="true"><span style="width:${width(fraction)}"></span>${tickMark}</span>`
}

const clock = (iso: string) => `${iso.slice(11, 19)} UTC`

function renderGrader(grader: RunRecord['graders'][number]): string {
  const chip = grader.passed
    ? '<span class="chip chip-pass">✓ pass</span>'
    : '<span class="chip chip-fail">✗ fail</span>'
  const weight = grader.weight !== 1 ? `<span class="muted">×${grader.weight}</span>` : ''
  const badge = grader.withOnly ? '<span class="badge">plugin-fired indicator</span>' : ''
  const extras: string[] = []
  if (grader.judgeVotes) {
    extras.push(
      `<div class="kv"><span>Judge votes</span><span class="votes">${grader.judgeVotes.map(v => (v ? '✓' : '✗')).join(' ')}</span></div>`,
    )
  }
  if (grader.evidence !== undefined) {
    extras.push(
      `<div class="kv"><span>Evidence (what the judge was shown; for an image, a description of what was sent)</span></div><pre class="evidence">${escapeHtml(grader.evidence)}</pre>`,
    )
  }
  return `<details class="grader"${grader.passed ? '' : ' open'}>
<summary>${chip} <span class="grader-name">${escapeHtml(grader.name)}</span> ${weight} ${badge}</summary>
<div class="grader-body">
<p class="explanation">${escapeHtml(grader.explanation)}</p>
${extras.join('')}
</div>
</details>`
}

function renderRun(run: RunRecord, index: number, kind: 'm-accent' | 'm-base'): string {
  const error = run.error ? `<p class="note">Error: ${escapeHtml(run.error)}</p>` : ''
  return `<div class="run${run.error ? ' run-error' : ''}">
<div class="run-head">
<span class="run-title">Run ${index + 1}</span>
${meter(run.score, kind)}
<span class="num">${percent(run.score)}</span>
<span class="muted num">${plural(run.turns, 'turn')} · ${money(run.costUsd)} · ${clock(run.startedAt)}</span>
</div>
${error}
<div class="graders">${run.graders.map(renderGrader).join('\n')}</div>
</div>`
}

function renderArm(label: string, runs: RunRecord[], score: number, passRate: number, kind: 'm-accent' | 'm-base'): string {
  return `<section class="arm">
<div class="arm-head">
<span class="arm-label">${label}</span>
${meter(score, kind)}
<span class="num">${percent(score)}</span>
<span class="muted num">${percent(passRate)} of runs perfect</span>
</div>
${runs.map((run, i) => renderRun(run, i, kind)).join('\n')}
</section>`
}

function renderGraderDef(grader: CaseJson['graders'][number]): string {
  const weight = grader.weight !== 1 ? `<span class="muted">weight ×${String(grader.weight)}</span>` : ''
  const body =
    typeof grader.graderMarkdown === 'string'
      ? `<div class="md">${renderMarkdown(grader.graderMarkdown)}</div>`
      : `<div class="config">${Object.entries((grader.config as Record<string, unknown>) ?? {})
          .map(([key, value]) => `<div class="kv"><span>${escapeHtml(key)}</span><code>${escapeHtml(JSON.stringify(value))}</code></div>`)
          .join('')}</div>`
  return `<div class="grader-def">
<div class="grader-def-head"><span class="grader-name">${escapeHtml(String(grader.name))}</span><span class="badge">${escapeHtml(String(grader.type))}</span>${weight}</div>
${body}
</div>`
}

function renderCase(c: CaseJson, index: number, ablation: boolean, threshold: number): string {
  const agg = c.aggregates
  const without = ablation && 'without' in c.arms ? (c.arms.without ?? []) : []
  const delta = agg.delta
  const regressed = ablation && delta !== undefined && deltaClass(delta) === 'delta-neg'
  const arms = [
    renderArm(ablation ? 'With plugin' : 'Runs', c.arms.with, agg.score, agg.passRate, 'm-accent'),
    ...(ablation ? [renderArm('Baseline (no plugin)', without, agg.scoreWithout ?? 0, agg.passRateWithout ?? 0, 'm-base')] : []),
  ]
  return `<article class="case${regressed ? ' case-regressed' : ''}" id="case-${index + 1}">
<div class="case-head">
<h2>${escapeHtml(c.name)}</h2>
<span class="muted mono">${escapeHtml(c.dir)}</span>
<span class="spacer"></span>

${ablation && delta !== undefined ? deltaSpan(delta) : ''}
${ablation ? '<span class="muted">with plugin</span>' : ''}
${meter(agg.score, 'm-accent', threshold)}
<span class="num case-score">${percent(agg.score)}</span>
</div>

<details class="section" open>
<summary>Results</summary>
${arms.join('')}
</details>
<details class="section" open>
<summary>Prompt</summary>
<div class="md">${renderMarkdown(c.promptMarkdown)}</div>
</details>
<details class="section" open>
<summary>Graders — what "good" means for this case</summary>
${c.graders.map(renderGraderDef).join('\n')}
</details>
</article>`
}

/** The self-contained report.html for one suite run; every value is rendered into the markup. */
export function renderHtmlReport(aggregate: Aggregate, options: HtmlReportOptions = {}): string {
  const { suite, cases } = aggregate
  const ablation = suite.ablation === 'with-without'
  const plugin = suite.plugins[0]
  const title = plugin ? `${plugin.name}${plugin.version ? ` v${plugin.version}` : ''}` : 'Eval suite'
  const runs = cases.flatMap(c => [...c.arms.with, ...('without' in c.arms ? (c.arms.without ?? []) : [])])
  const thresholdText = percent(suite.threshold)
  const started = (options.generatedAt ?? new Date(aggregate.startedAt)).toISOString()
  const rootLabel = options.rootLabel ?? (plugin ? relative(process.cwd(), plugin.path) || '.' : undefined)
  const deltas = cases.map(c => c.aggregates.delta).filter((d): d is number => d !== undefined)
  const count = (cls: string) => deltas.filter(d => deltaClass(d) === cls).length
  const meanDelta = 'meanDelta' in aggregate.aggregates ? (aggregate.aggregates.meanDelta ?? 0) : 0
  const baselineScore = deltas.length
    ? cases.reduce((sum, c) => sum + (c.aggregates.scoreWithout ?? 0), 0) / cases.length
    : 0
  const filters = [
    ...(suite.caseFilter ? [`--case ${suite.caseFilter}`] : []),
    ...(suite.tagFilters ?? []).map(tag => `--tag ${tag}`),
  ]

  const verdict = ablation
    ? `<p class="verdict">Plugin effect: ${deltaSpan(meanDelta)} vs baseline — improved ${count('delta-pos')} · flat ${count('delta-zero')} · regressed ${count('delta-neg')} of ${plural(cases.length, 'case')}.</p>`
    : ''
  const ablationTiles = ablation
    ? `<div class="tile"><span class="label">Ablation Δ</span><span class="value num ${deltaClass(meanDelta)}">${(meanDelta * 100).toFixed(1)}</span><span class="sub">score points vs baseline, ${deltas.length} of ${plural(cases.length, 'case')}</span></div>
<div class="tile"><span class="label">Baseline score</span><span class="value num">${percent(baselineScore)}</span><span class="sub">without the plugin</span></div>`
    : ''
  const ablationLegend = ablation
    ? '<li>"With plugin" and "Baseline" runs are identical except for the plugin being loaded; Δ is the with-plugin score minus the baseline score.</li>'
    : '<li><strong>No baseline arm was run</strong> (ablation off) — this report shows absolute scores only and cannot say whether the plugin caused them. Re-run with <code>--ablation with-without</code> to measure the plugin’s effect.</li>'
  const partial = aggregate.partial
    ? '<div class="banner"><span class="chip-warn">⚠ Partial</span> The run stopped early (cost ceiling or authentication failure); some cases have fewer runs than planned.</div>\n'
    : ''
  const body = cases.length
    ? `<div class="toolbar"><button type="button" data-act="expand">Expand all</button><button type="button" data-act="collapse">Collapse all</button></div>
${cases.map((c, i) => renderCase(c, i, ablation, suite.threshold)).join('\n')}`
    : '<p class="muted">No cases in this result file.</p>'

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Eval report — ${escapeHtml(title)}</title>
</head>
<body>
<style>
${STYLE}</style>
<div class="wrap">
<header>
<div class="eyebrow">Plugin eval report</div>
<h1>${escapeHtml(title)}</h1>
${verdict}
<div class="meta">
${rootLabel === undefined ? '' : `<span class="mono">${escapeHtml(rootLabel)}</span>`}
<span>Claude Code v${escapeHtml(aggregate.claudeVersion)}</span>
<span class="num">${started.slice(0, 10)} ${started.slice(11, 16)} UTC</span>
<span class="num">${Math.round(aggregate.durationSeconds)}s</span>
<span class="num">${money(aggregate.costUsd)}</span>
<span class="num">${plural(runs.length, 'run')}</span>



<span>${options.judgeModel ? `judge ${escapeHtml(options.judgeModel)}` : 'judge default'}</span>
<span class="num">threshold ${thresholdText}</span>
${filters.length ? `<span>filtered: ${escapeHtml(filters.join(' '))}</span>` : ''}
</div>
</header>
${partial}
<section class="tiles">
<div class="tile hero"><span class="label">Suite score${ablation ? ' · with plugin' : ''}</span><span class="value">${percent(aggregate.aggregates.overallScore)}</span><span class="sub">mean of per-case scores</span></div>
${ablationTiles}
<div class="tile"><span class="label">Cases</span><span class="value num">${cases.length}</span><span class="sub">${aggregate.aggregates.casesPassed} of ${cases.length} ≥ ${thresholdText} threshold</span></div>
<div class="tile"><span class="label">Perfect runs</span><span class="value num">${percent(runs.length ? runs.filter(r => r.passed).length / runs.length : 0)}</span><span class="sub">runs where every grader passed</span></div>
</section>
<details class="section legend">
<summary>How to read this report</summary>
<ul class="legend-list">
<li>A run's score is the weighted fraction of its graders that passed; a "perfect" run passed every grader.</li>
<li>A case's score is the mean of its runs; a case passes when its score is at or above the ${thresholdText} threshold (the tick on each case bar).</li>
<li>The suite score is the mean of the per-case scores.</li>
<li>Judge votes are independent samples of the LLM judge; the majority decides pass or fail.</li>
${ablationLegend}

</ul>
</details>
${body}
<footer>Generated by <code>claude plugin eval</code> · schema v1 · scores are not comparable across different suites</footer>
</div>
<script>
${SCRIPT}</script>
</body>
</html>
`
}
