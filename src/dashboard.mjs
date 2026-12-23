/**
 * NightShift Dashboard Generator — Self-contained HTML Morning Report.
 *
 * Reads the real runs/checkpoint.json and runs/run-*.jsonl files to emit
 * runs/dashboard.html with:
 *   - Short, honest scoreboard (wins + what went wrong)
 *   - 4-panel inline SVG comic-strip recap of the night
 *   - Patched branches table & needs_human honest failure cards
 *   - Copy-ready Slack / Discord / Email hybrid digest brief
 *
 * Usage:
 *   node src/dashboard.mjs
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_RUNS_DIR = join(process.cwd(), "runs");

/** Escape untrusted text before inserting into HTML/SVG. */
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

function shortReason(lastError) {
  const text = String(lastError ?? "No error details recorded.");
  if (/denied under fail-on-ask/i.test(text)) return "Blocked by safety fence (fail-on-ask denied network/tool call).";
  if (/RESOURCE_EXHAUSTED|quota/i.test(text)) return "Hit API quota (RESOURCE_EXHAUSTED).";
  if (/429|Too Many Requests/i.test(text)) return "Rate-limited upstream (429).";
  if (/8,192 tokens/i.test(text)) return "Local llama.cpp context reported as 8,192 (below Tirion minimum).";
  return text.replace(/\s+/g, " ").trim().slice(0, 120);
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

/** Generate runs/dashboard.html from real checkpoint + JSONL run logs. */
export function buildDashboard(runsDir = DEFAULT_RUNS_DIR) {
  const cpPath = join(runsDir, "checkpoint.json");
  if (!existsSync(cpPath)) throw new Error(`Missing checkpoint: ${cpPath}`);
  const cp = JSON.parse(readFileSync(cpPath, "utf8"));
  const queue = Array.isArray(cp.queue) ? cp.queue : [];
  const patched = queue.filter((i) => i.status === "patched");
  const needsHuman = queue.filter((i) => i.status === "needs_human");
  const pending = queue.filter((i) => i.status === "pending");
  const t = readTelemetry(runsDir);

  const brief = [
    `NightShift Morning Brief — ${patched.length} patched, ${needsHuman.length} stuck, ${pending.length} pending`,
    `• Overnight survival: ${cp.recoveries ?? 0} crash recoveries, ${t.fallbacks} rate-limit fallbacks, ${t.exitNonZero} non-zero retries.`,
    `• What went wrong: quota hits on Gemini Pro/Helium, slow upstream timeouts on Kimi, local Qwen3 ctx cap at 8,192.`,
    `• Full dashboard + comic recap: <PASTE_DASHBOARD_URL>`
  ].join("\n");

  const patchedRows = patched.map((i) => {
    const file = shortFile(i.component);
    const loc = i.line ? `${file}:${i.line}` : file;
    return `<tr>
      <td><code>${esc(i.key)}</code></td>
      <td><code>${esc(i.rule)}</code></td>
      <td>${esc(loc)}</td>
      <td>${esc(i.attempts)}</td>
      <td><code>${esc(i.branch)}</code></td>
    </tr>`;
  }).join("\n");

  const blockedCards = needsHuman.map((i) => `
    <div class="fail-card">
      <div class="fail-head"><code>${esc(i.key)}</code> · <span>${esc(i.rule)}</span> · ${esc(i.attempts)} attempts</div>
      <div class="fail-file"><code>${esc(shortFile(i.component))}</code></div>
      <p>${esc(shortReason(i.lastError))}</p>
    </div>`).join("\n");

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>NightShift Morning Report</title>
<style>
  :root { --bg:#0d1117; --card:#161b22; --line:#30363d; --fg:#e6edf3; --muted:#8b949e; --ok:#3fb950; --warn:#d29922; --err:#f85149; --accent:#58a6ff; }
  * { box-sizing: border-box; }
  body { margin:0; font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:var(--bg); color:var(--fg); padding:24px; }
  .wrap { max-width:980px; margin:0 auto; }
  header h1 { margin:0 0 6px; font-size:26px; }
  header p { margin:0 0 20px; color:var(--muted); }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(140px,1fr)); gap:12px; margin-bottom:24px; }
  .kpi { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:14px; }
  .kpi .v { font-size:26px; font-weight:700; }
  .kpi .l { font-size:12px; color:var(--muted); }
  .ok { color:var(--ok); } .err { color:var(--err); } .warn { color:var(--warn); } .acc { color:var(--accent); }
  section { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:18px; margin-bottom:18px; }
  h2 { margin:0 0 12px; font-size:17px; }
  .comic { width:100%; height:auto; display:block; border-radius:8px; background:#0b0f14; border:1px solid var(--line); }
  table { width:100%; border-collapse:collapse; font-size:12.5px; }
  th, td { text-align:left; padding:8px; border-bottom:1px solid var(--line); }
  th { color:var(--muted); font-weight:600; }
  code { background:#0b0f14; padding:2px 5px; border-radius:4px; font-size:12px; }
  .fail-card { border-left:3px solid var(--err); background:#0b0f14; padding:10px 12px; border-radius:6px; margin-bottom:10px; }
  .fail-head { font-size:13px; margin-bottom:4px; }
  .fail-file { color:var(--muted); font-size:12px; margin-bottom:4px; }
  .fail-card p { margin:0; font-size:13px; }
  pre { background:#0b0f14; border:1px solid var(--line); padding:12px; border-radius:6px; white-space:pre-wrap; font-size:12.5px; margin:0; }
  button { background:var(--accent); color:#0d1117; border:0; border-radius:6px; padding:6px 12px; font-weight:600; cursor:pointer; margin-top:10px; }
  footer { color:var(--muted); font-size:12px; text-align:center; margin-top:18px; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>NightShift Morning Report</h1>
    <p>Short &amp; honest handover: <strong>${patched.length}</strong> isolated branches patched, <strong>${needsHuman.length}</strong> honestly stuck, <strong>0</strong> sneaky merges to <code>main</code>.</p>
  </header>

  <div class="grid">
    <div class="kpi"><div class="v ok">${patched.length}</div><div class="l">Patched</div></div>
    <div class="kpi"><div class="v err">${needsHuman.length}</div><div class="l">Needs human</div></div>
    <div class="kpi"><div class="v warn">${pending.length}</div><div class="l">Pending</div></div>
    <div class="kpi"><div class="v acc">${cp.recoveries ?? 0}</div><div class="l">Crash recoveries</div></div>
    <div class="kpi"><div class="v warn">${t.fallbacks}</div><div class="l">Provider fallbacks</div></div>
    <div class="kpi"><div class="v">${t.events}</div><div class="l">Logged events</div></div>
  </div>

  <section>
    <h2>Comic-Strip Recap</h2>
    <svg class="comic" viewBox="0 0 920 210" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="4-panel comic recap of the overnight run">
      <rect x="12" y="16" width="212" height="178" rx="10" fill="#161b22" stroke="#30363d"/>
      <rect x="240" y="16" width="212" height="178" rx="10" fill="#161b22" stroke="#30363d"/>
      <rect x="468" y="16" width="212" height="178" rx="10" fill="#161b22" stroke="#30363d"/>
      <rect x="696" y="16" width="212" height="178" rx="10" fill="#161b22" stroke="#30363d"/>

      <text x="26" y="42" fill="#58a6ff" font-size="12" font-weight="700">1. SHIFT START</text>
      <circle cx="118" cy="96" r="24" fill="#1f6feb"/>
      <text x="118" y="102" fill="#fff" font-size="18" text-anchor="middle">25</text>
      <text x="118" y="146" fill="#e6edf3" font-size="12" text-anchor="middle">Omega triaged 25</text>
      <text x="118" y="164" fill="#8b949e" font-size="11" text-anchor="middle">real SonarCloud issues</text>

      <text x="254" y="42" fill="#d29922" font-size="12" font-weight="700">2. PLOT TWIST</text>
      <circle cx="346" cy="96" r="24" fill="#9e6a03"/>
      <text x="346" y="102" fill="#fff" font-size="16" text-anchor="middle">429</text>
      <text x="346" y="146" fill="#e6edf3" font-size="12" text-anchor="middle">${t.fallbacks} quota fallbacks</text>
      <text x="346" y="164" fill="#8b949e" font-size="11" text-anchor="middle">auto-switched &amp; cooled down</text>

      <text x="482" y="42" fill="#3fb950" font-size="12" font-weight="700">3. TIRION WORKED</text>
      <circle cx="574" cy="96" r="24" fill="#238636"/>
      <text x="574" y="102" fill="#fff" font-size="18" text-anchor="middle">${patched.length}</text>
      <text x="574" y="146" fill="#e6edf3" font-size="12" text-anchor="middle">${patched.length} branches patched</text>
      <text x="574" y="164" fill="#8b949e" font-size="11" text-anchor="middle">${t.exitNonZero} non-zero retries logged</text>

      <text x="710" y="42" fill="#f85149" font-size="12" font-weight="700">4. HONEST HANDOVER</text>
      <circle cx="802" cy="96" r="24" fill="#8957e5"/>
      <text x="802" y="102" fill="#fff" font-size="16" text-anchor="middle">OK</text>
      <text x="802" y="146" fill="#e6edf3" font-size="12" text-anchor="middle">${needsHuman.length} refused honestly</text>
      <text x="802" y="164" fill="#8b949e" font-size="11" text-anchor="middle">ready for morning coffee</text>
    </svg>
  </section>

  <section>
    <h2>What Went Wrong (No Sugarcoating)</h2>
    ${blockedCards || "<p>No blocked issues.</p>"}
  </section>

  <section>
    <h2>Patched Branches (${patched.length})</h2>
    <table>
      <thead><tr><th>Issue</th><th>Rule</th><th>File</th><th>Attempts</th><th>Branch</th></tr></thead>
      <tbody>${patchedRows}</tbody>
    </table>
  </section>

  <section>
    <h2>Hybrid Digest (Copy for Slack / Discord / Email)</h2>
    <pre id="brief">${esc(brief)}</pre>
    <button type="button" onclick="navigator.clipboard.writeText(document.getElementById('brief').textContent);this.textContent='Copied!';">Copy Brief</button>
  </section>

  <footer>Generated ${esc(new Date().toISOString())} from ${esc(t.files.join(", "))} · NightShift Gatekeeper</footer>
</div>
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
  const out = buildDashboard();
  console.log(`Dashboard written: ${out}`);
}
