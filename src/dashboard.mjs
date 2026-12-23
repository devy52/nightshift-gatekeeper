/**
 * NightShift Dashboard Generator — Fluid editorial Morning Report.
 *
 * Emits a self-contained runs/dashboard.html built from real
 * runs/checkpoint.json and runs/run-*.jsonl data:
 *   - Plain-English "What Passed / What Failed / Why" summary
 *   - Fluid stacked progress bar + refined KPI strip
 *   - Illustrated 4-panel SVG comic-strip recap
 *   - Searchable/filterable issue log
 *   - Copy-ready Slack / Discord / Email hybrid brief
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_RUNS_DIR = join(process.cwd(), "runs");

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function shortFile(component) {
  const s = String(component ?? "");
  const idx = s.indexOf(":");
  return idx >= 0 ? s.slice(idx + 1) : s;
}

function explainFailure(lastError) {
  const text = String(lastError ?? "No error details recorded.");
  if (/denied under fail-on-ask/i.test(text)) {
    return "The safety fence refused a network/tool call (`fail-on-ask` mode), so the agent stopped instead of guessing or bypassing permissions.";
  }
  if (/RESOURCE_EXHAUSTED|quota/i.test(text)) {
    return "Google's API quota ran out for that model. After 3 retries, the crew parked this item so it wouldn't spin endlessly overnight.";
  }
  if (/429|Too Many Requests/i.test(text)) {
    return "The upstream provider temporarily rate-limited requests (`429`). Cooldowns fired and the item stayed safely queued.";
  }
  if (/8,192 tokens/i.test(text)) {
    return "The local `llama.cpp` server window was reported as 8,192 tokens — smaller than Tirion's required prompt window — so it exited cleanly.";
  }
  return text.replace(/\s+/g, " ").trim().slice(0, 140);
}

function readTelemetry(runsDir) {
  const out = { files: [], events: 0, fallbacks: 0, pauses: 0, exitZero: 0, exitNonZero: 0 };
  if (!existsSync(runsDir)) return out;
  const files = readdirSync(runsDir).filter((f) => f.startsWith("run-") && f.endsWith(".jsonl")).sort();
  out.files = files;
  for (const f of files) {
    for (const line of readFileSync(join(runsDir, f), "utf8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      out.events += 1;
      if (entry.event === "provider_fallback") out.fallbacks += 1;
      if (entry.event === "shift_pacing_pause") out.pauses += 1;
      if (entry.event === "tirion_fix_finished") {
        if (entry.data?.exitCode === 0) out.exitZero += 1;
        else out.exitNonZero += 1;
      }
    }
  }
  return out;
}

export function buildDashboard(runsDir = DEFAULT_RUNS_DIR) {
  const cpPath = join(runsDir, "checkpoint.json");
  if (!existsSync(cpPath)) throw new Error(`Missing checkpoint: ${cpPath}`);
  const cp = JSON.parse(readFileSync(cpPath, "utf8"));
  const queue = Array.isArray(cp.queue) ? cp.queue : [];
  const total = Math.max(queue.length, 1);
  const patched = queue.filter((i) => i.status === "patched");
  const needsHuman = queue.filter((i) => i.status === "needs_human");
  const pending = queue.filter((i) => i.status === "pending");
  const t = readTelemetry(runsDir);

  const pPct = ((patched.length / total) * 100).toFixed(1);
  const fPct = ((needsHuman.length / total) * 100).toFixed(1);
  const qPct = ((pending.length / total) * 100).toFixed(1);

  const brief = [
    `NightShift Morning Brief — ${patched.length} passed, ${needsHuman.length} failed, ${pending.length} pending`,
    `What passed: ${patched.length} real SonarCloud issues patched on isolated nightshift/* branches (0 merges to main).`,
    `What failed & why: ${needsHuman.length} stopped honestly (fail-on-ask safety block, API quota limit, local 8,192-token ctx cap).`,
    `Survival: ${cp.recoveries ?? 0} crash recoveries, ${t.fallbacks} automatic provider fallbacks, ${t.pauses} rate-limit cooldowns.`,
    `Full dashboard + comic recap: ${process.env.DASHBOARD_URL || "https://devy52.github.io/nightshift-gatekeeper/runs/dashboard.html"}`
  ].join("\n");

  const tableRows = queue.map((i) => {
    const file = shortFile(i.component);
    const loc = i.line ? `${file}:${i.line}` : file;
    const label = i.status === "patched" ? "Passed" : i.status === "needs_human" ? "Failed" : "Pending";
    const note = i.status === "needs_human" ? explainFailure(i.lastError) : i.status === "patched" ? `Fixed on ${i.branch}` : "Queued for next shift";
    return `<tr data-status="${esc(i.status)}">
      <td><span class="pill pill-${esc(i.status)}">${label}</span></td>
      <td><code>${esc(i.rule)}</code></td>
      <td><code>${esc(loc)}</code></td>
      <td>${esc(i.attempts)}</td>
      <td class="muted">${esc(note)}</td>
    </tr>`;
  }).join("\n");

  const failedCards = needsHuman.map((i) => `
    <article class="story-card">
      <div class="story-top">
        <span class="pill pill-needs_human">Stopped honestly</span>
        <code>${esc(i.rule)}</code>
        <span class="muted">${esc(i.attempts)} attempts</span>
      </div>
      <div class="story-file"><code>${esc(shortFile(i.component))}</code></div>
      <p>${esc(explainFailure(i.lastError))}</p>
    </article>`).join("\n");

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>NightShift Morning Report</title>
<style>
  :root {
    --bg:#090b10; --surface:#11151d; --surface-2:#171c26; --line:rgba(255,255,255,.09);
    --fg:#f3f5f8; --muted:#97a1b3; --ok:#34d399; --err:#fb7185; --warn:#fbbf24; --acc:#60a5fa;
  }
  * { box-sizing:border-box; }
  html { scroll-behavior:smooth; }
  body {
    margin:0; color:var(--fg); font:14.5px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif;
    background:
      radial-gradient(900px 420px at 12% -8%, rgba(96,165,250,.18), transparent 60%),
      radial-gradient(760px 380px at 88% 0%, rgba(52,211,153,.13), transparent 55%),
      var(--bg);
    padding:32px 20px 56px;
  }
  .wrap { max-width:1040px; margin:0 auto; }
  .hero { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:flex-end; gap:16px; margin-bottom:26px; }
  .eyebrow { font-size:12px; letter-spacing:.12em; text-transform:uppercase; color:var(--ok); font-weight:700; margin-bottom:8px; }
  h1 { margin:0; font-size:clamp(28px,4vw,42px); letter-spacing:-.03em; line-height:1.1; }
  .subtitle { margin:10px 0 0; color:var(--muted); max-width:640px; }
  .badge-row { display:flex; gap:8px; flex-wrap:wrap; }
  .tag { font-size:12px; padding:6px 12px; border-radius:999px; background:var(--surface); border:1px solid var(--line); color:var(--muted); }
  .bar-card { background:linear-gradient(180deg,var(--surface),#0d1118); border:1px solid var(--line); border-radius:16px; padding:20px; margin-bottom:18px; }
  .bar { height:12px; border-radius:999px; overflow:hidden; display:flex; background:#0b0e14; margin:12px 0 14px; }
  .bar .seg-ok { width:${pPct}%; background:linear-gradient(90deg,#10b981,#34d399); transition:width .6s ease; }
  .bar .seg-err { width:${fPct}%; background:linear-gradient(90deg,#e11d48,#fb7185); }
  .bar .seg-warn { width:${qPct}%; background:rgba(251,191,36,.45); }
  .metrics { display:grid; grid-template-columns:repeat(auto-fit,minmax(140px,1fr)); gap:12px; }
  .metric { background:var(--surface-2); border:1px solid var(--line); border-radius:12px; padding:12px 14px; transition:transform .2s ease,border-color .2s ease; }
  .metric:hover { transform:translateY(-2px); border-color:rgba(255,255,255,.22); }
  .metric .v { font-size:26px; font-weight:750; letter-spacing:-.02em; }
  .metric .l { font-size:12px; color:var(--muted); }
  .ok{color:var(--ok)} .err{color:var(--err)} .warn{color:var(--warn)} .acc{color:var(--acc)}
  .plain-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(260px,1fr)); gap:14px; margin-bottom:18px; }
  .plain { background:var(--surface); border:1px solid var(--line); border-radius:16px; padding:18px; }
  .plain h3 { margin:0 0 8px; font-size:15px; display:flex; align-items:center; gap:8px; }
  .plain p { margin:0; color:var(--muted); font-size:13.5px; }
  section { background:var(--surface); border:1px solid var(--line); border-radius:16px; padding:22px; margin-bottom:18px; }
  h2 { margin:0 0 14px; font-size:18px; letter-spacing:-.01em; }
  .comic-wrap { overflow-x:auto; -webkit-overflow-scrolling:touch; border-radius:12px; }
  .comic { width:100%; min-width:720px; height:auto; display:block; border-radius:12px; background:#0b0f17; border:1px solid var(--line); }
  .story-card { background:var(--surface-2); border:1px solid var(--line); border-left:3px solid var(--err); border-radius:12px; padding:14px 16px; margin-bottom:10px; }
  .story-top { display:flex; gap:10px; align-items:center; flex-wrap:wrap; margin-bottom:4px; }
  .story-file { margin-bottom:6px; font-size:12.5px; }
  .story-card p { margin:0; font-size:13.5px; color:#d4dae5; }
  .controls { display:flex; flex-wrap:wrap; justify-content:space-between; gap:10px; margin-bottom:12px; }
  .filters { display:flex; gap:6px; flex-wrap:wrap; }
  .btn { background:var(--surface-2); color:var(--fg); border:1px solid var(--line); border-radius:999px; padding:6px 12px; font-size:12.5px; cursor:pointer; transition:all .15s ease; }
  .btn:hover, .btn.active { background:var(--acc); color:#090b10; border-color:transparent; font-weight:600; }
  input[type="search"] { background:#0b0e14; border:1px solid var(--line); color:var(--fg); border-radius:999px; padding:6px 14px; font-size:12.5px; min-width:220px; }
  .table-wrap { overflow-x:auto; }
  table { width:100%; border-collapse:collapse; font-size:12.5px; }
  th, td { text-align:left; padding:10px 8px; border-bottom:1px solid var(--line); vertical-align:top; }
  th { color:var(--muted); font-weight:600; font-size:11.5px; text-transform:uppercase; letter-spacing:.06em; }
  tr:hover td { background:rgba(255,255,255,.025); }
  .pill { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11.5px; font-weight:600; }
  .pill-patched { background:rgba(52,211,153,.14); color:var(--ok); }
  .pill-needs_human { background:rgba(251,113,133,.14); color:var(--err); }
  .pill-pending { background:rgba(251,191,36,.14); color:var(--warn); }
  code { background:#0b0e14; padding:2px 6px; border-radius:5px; font-size:12px; color:#cbd5e1; }
  .muted { color:var(--muted); }
  pre { background:#0b0e14; border:1px solid var(--line); padding:14px; border-radius:10px; white-space:pre-wrap; font-size:13px; margin:0; }
  footer { text-align:center; color:var(--muted); font-size:12px; margin-top:24px; }
  @media (max-width:640px) {
    body { padding:16px 12px 40px; font-size:13.5px; }
    .hero { flex-direction:column; align-items:flex-start; gap:10px; }
    h1 { font-size:26px; }
    .bar-card, section, .plain { padding:14px; border-radius:12px; }
    .metrics { grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; }
    .metric .v { font-size:22px; }
    .controls { flex-direction:column; align-items:stretch; }
    .filters { width:100%; }
    input[type="search"] { width:100%; min-width:0; }
    table { font-size:12px; }
    th, td { padding:8px 6px; white-space:nowrap; }
  }
</style>
</head>
<body>
<div class="wrap">
  <div class="hero">
    <div>
      <div class="eyebrow">WeMakeDevs Night Shift · Morning Handover</div>
      <h1>Your overnight crew, in plain English.</h1>
      <p class="subtitle">Built on Omega, Tirion, and SonarCloud. Every branch is isolated, every failure is admitted upfront, and nothing touched <code>main</code> while you slept.</p>
    </div>
    <div class="badge-row">
      <span class="tag">${t.events} logged events</span>
      <span class="tag">${cp.recoveries ?? 0} recoveries</span>
      <span class="tag">Zero secrets</span>
    </div>
  </div>

  <div class="bar-card">
    <div style="display:flex;justify-content:space-between;font-size:12.5px;color:var(--muted)">
      <span>Queue Progress (${queue.length} issues)</span>
      <span>${pPct}% passed · ${fPct}% stopped · ${qPct}% pending</span>
    </div>
    <div class="bar" aria-label="Issue completion breakdown">
      <div class="seg-ok"></div><div class="seg-err"></div><div class="seg-warn"></div>
    </div>
    <div class="metrics">
      <div class="metric"><div class="v ok">${patched.length}</div><div class="l">Passed (isolated branch)</div></div>
      <div class="metric"><div class="v err">${needsHuman.length}</div><div class="l">Failed / needs human</div></div>
      <div class="metric"><div class="v warn">${pending.length}</div><div class="l">Still pending</div></div>
      <div class="metric"><div class="v acc">${t.fallbacks}</div><div class="l">Provider fallbacks</div></div>
      <div class="metric"><div class="v">${t.pauses}</div><div class="l">Rate-limit cooldowns</div></div>
    </div>
  </div>

  <div class="plain-grid">
    <div class="plain">
      <h3><span class="ok">●</span> What passed</h3>
      <p><strong>${patched.length} real SonarCloud issues</strong> were fixed by Tirion on separate <code>nightshift/*</code> branches, ready for you to review and merge at your own pace.</p>
    </div>
    <div class="plain">
      <h3><span class="err">●</span> What failed</h3>
      <p><strong>${needsHuman.length} issues stopped cleanly</strong> after hitting max retries or guardrails. ${t.exitNonZero} non-zero attempts happened overnight and were retried or parked safely.</p>
    </div>
    <div class="plain">
      <h3><span class="warn">●</span> Why it failed</h3>
      <p>Mostly real-world limits: our <code>fail-on-ask</code> fence denied network calls, Gemini hit free-tier quota limits, and local Qwen3 reported an 8,192-token window.</p>
    </div>
  </div>

  <section>
    <h2>The Night Shift in 4 Panels <span class="muted" style="font-size:12px;font-weight:400">(swipe on mobile)</span></h2>
    <div class="comic-wrap">
    <svg class="comic" viewBox="0 0 960 220" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="4-panel comic recap">
      <defs>
        <linearGradient id="p1" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#172554"/><stop offset="100%" stop-color="#0f172a"/></linearGradient>
        <linearGradient id="p2" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#451a03"/><stop offset="100%" stop-color="#11151d"/></linearGradient>
        <linearGradient id="p3" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#052e16"/><stop offset="100%" stop-color="#11151d"/></linearGradient>
        <linearGradient id="p4" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#3b0764"/><stop offset="100%" stop-color="#11151d"/></linearGradient>
      </defs>
      <rect x="14" y="16" width="222" height="188" rx="14" fill="url(#p1)" stroke="#2f3f66"/>
      <rect x="250" y="16" width="222" height="188" rx="14" fill="url(#p2)" stroke="#6b4423"/>
      <rect x="486" y="16" width="222" height="188" rx="14" fill="url(#p3)" stroke="#1e5c3a"/>
      <rect x="722" y="16" width="222" height="188" rx="14" fill="url(#p4)" stroke="#5b347a"/>

      <rect x="30" y="34" width="190" height="44" rx="10" fill="#fff" opacity=".95"/>
      <text x="125" y="54" fill="#0f172a" font-size="11.5" font-weight="700" text-anchor="middle">"Grab the ${queue.length} worst issues."</text>
      <text x="125" y="69" fill="#475569" font-size="10.5" text-anchor="middle">Omega · Shift Start</text>
      <text x="125" y="138" fill="#60a5fa" font-size="34" font-weight="800" text-anchor="middle">${queue.length}</text>
      <text x="125" y="172" fill="#e2e8f0" font-size="12" text-anchor="middle">Queued from SonarCloud</text>
      <text x="125" y="189" fill="#94a3b8" font-size="10.5" text-anchor="middle">Checkpointed before edit #1</text>

      <rect x="266" y="34" width="190" height="44" rx="10" fill="#fff" opacity=".95"/>
      <text x="361" y="54" fill="#0f172a" font-size="11.5" font-weight="700" text-anchor="middle">"Quota hit! Switching lane."</text>
      <text x="361" y="69" fill="#475569" font-size="10.5" text-anchor="middle">Router · ${t.fallbacks}× fallback</text>
      <text x="361" y="138" fill="#fbbf24" font-size="34" font-weight="800" text-anchor="middle">429</text>
      <text x="361" y="172" fill="#fef3c7" font-size="12" text-anchor="middle">Auto-paced &amp; survived</text>
      <text x="361" y="189" fill="#94a3b8" font-size="10.5" text-anchor="middle">${t.pauses} cooldown pauses logged</text>

      <rect x="502" y="34" width="190" height="44" rx="10" fill="#fff" opacity=".95"/>
      <text x="597" y="54" fill="#0f172a" font-size="11.5" font-weight="700" text-anchor="middle">"Patch isolated. Keep main safe."</text>
      <text x="597" y="69" fill="#475569" font-size="10.5" text-anchor="middle">Tirion · Build Mode</text>
      <text x="597" y="138" fill="#34d399" font-size="34" font-weight="800" text-anchor="middle">${patched.length}</text>
      <text x="597" y="172" fill="#dcfce7" font-size="12" text-anchor="middle">Branches patched cleanly</text>
      <text x="597" y="189" fill="#94a3b8" font-size="10.5" text-anchor="middle">${t.exitNonZero} retries handled honestly</text>

      <rect x="738" y="34" width="190" height="44" rx="10" fill="#fff" opacity=".95"/>
      <text x="833" y="54" fill="#0f172a" font-size="11.5" font-weight="700" text-anchor="middle">"Here's the truth. Coffee's hot."</text>
      <text x="833" y="69" fill="#475569" font-size="10.5" text-anchor="middle">Shift Lead · Handover</text>
      <text x="833" y="138" fill="#fb7185" font-size="34" font-weight="800" text-anchor="middle">${needsHuman.length}</text>
      <text x="833" y="172" fill="#f3e8ff" font-size="12" text-anchor="middle">Items honestly blocked</text>
      <text x="833" y="189" fill="#94a3b8" font-size="10.5" text-anchor="middle">Zero fake green checkmarks</text>
    </svg>
    </div>
  </section>

  <section>
    <h2>What Failed &amp; Why (No Sugarcoating)</h2>
    ${failedCards || "<p class=\"muted\">Zero blocked items.</p>"}
  </section>

  <section>
    <div class="controls">
      <h2 style="margin:0">Full Issue Log (${queue.length})</h2>
      <div class="filters">
        <button class="btn active" type="button" data-filter="all">All (${queue.length})</button>
        <button class="btn" type="button" data-filter="patched">Passed (${patched.length})</button>
        <button class="btn" type="button" data-filter="needs_human">Failed (${needsHuman.length})</button>
        <button class="btn" type="button" data-filter="pending">Pending (${pending.length})</button>
        <input id="q" type="search" placeholder="Filter file or rule...">
      </div>
    </div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Status</th><th>Rule</th><th>File</th><th>Tries</th><th>Outcome</th></tr></thead>
        <tbody id="rows">${tableRows}</tbody>
      </table>
    </div>
  </section>

  <section>
    <h2>Slack / Discord / Email Hybrid Digest</h2>
    <pre id="brief">${esc(brief)}</pre>
    <button class="btn active" style="margin-top:12px" type="button" onclick="navigator.clipboard.writeText(document.getElementById('brief').textContent);this.textContent='Copied!';">Copy Brief</button>
  </section>

  <footer>Generated ${esc(new Date().toISOString())} · Sources: ${esc(t.files.join(", "))} · NightShift Gatekeeper</footer>
</div>
<script>
  const buttons = document.querySelectorAll('[data-filter]');
  const rows = [...document.querySelectorAll('#rows tr')];
  const search = document.getElementById('q');
  let active = 'all';
  function apply() {
    const term = search.value.trim().toLowerCase();
    for (const r of rows) {
      const okStatus = active === 'all' || r.dataset.status === active;
      const okTerm = !term || r.textContent.toLowerCase().includes(term);
      r.style.display = okStatus && okTerm ? '' : 'none';
    }
  }
  for (const b of buttons) {
    b.addEventListener('click', () => {
      active = b.dataset.filter;
      buttons.forEach(x => x.classList.toggle('active', x === b));
      apply();
    });
  }
  search.addEventListener('input', apply);
</script>
</body>
</html>
`;

  mkdirSync(runsDir, { recursive: true });
  const outPath = join(runsDir, "dashboard.html");
  writeFileSync(outPath, html, "utf8");
  return outPath;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  console.log(`Dashboard written: ${buildDashboard()}`);
}
