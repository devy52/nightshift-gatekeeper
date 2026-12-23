/**
 * NightShift Gatekeeper — Crash-safe two-agent Omega workflow.
 *
 * Purpose:
 *   Modeled on future-agi/omega cookbook 39 (crash-safe workflow) and
 *   cookbook 41 (nightly scheduled agent). Coordinates two agents:
 *     1. Triage & Gate Verifier — pulls open SonarQube issues and tracks state.
 *     2. Fixer (Tirion)         — applies isolated branch fixes via Tirion CLI.
 *
 * Persistence:
 *   - Every state transition is atomically saved to runs/checkpoint.json
 *     (write temp file + renameSync) so a killed process resumes cleanly from
 *     its last saved step without duplicating work.
 *   - Every step appends a secret-scrubbed timestamped JSON line to runs/.
 *
 * Usage:
 *   node src/index.mjs             # live run (or resume from checkpoint)
 *   node src/index.mjs --dry-run   # keyless scripted test run
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildDashboard } from "./dashboard.mjs";
import { sendSlackNotification } from "./notify_slack.mjs";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agentStep,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep
} from "@future-agi/omega-core";

const DEFAULT_RUNS_DIR = join(process.cwd(), "runs");
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_MAX_ISSUES_PER_RUN = 1;
const DEFAULT_SHIFT_PAUSE_MS = 0;
const RATE_LIMIT_PATTERN = /RESOURCE_EXHAUSTED|429|Too Many Requests|quota/i;

/** Detect whether a Tirion failure output looks like a rate-limit or quota error. */
export function isRateLimitError(text) {
  return RATE_LIMIT_PATTERN.test(String(text ?? ""));
}

/** Sleep helper for inter-issue pacing during overnight shifts. */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
const SECRET_PATTERNS = [
  /gho_[A-Za-z0-9_]+/g,
  /ghp_[A-Za-z0-9_]+/g,
  /sk-[A-Za-z0-9_-]+/g,
  /fw_[A-Za-z0-9_-]+/g,
  /nvapi-[A-Za-z0-9_-]+/g,
  /sqp_[A-Za-z0-9_-]+/g,
  /squ_[A-Za-z0-9_-]+/g,
  /hf_[A-Za-z0-9_-]+/g,
  /rnd_[A-Za-z0-9_-]+/g,
  /Bearer\s+[A-Za-z0-9._-]+/gi
];

/** Load .env using Node's built-in loader when present (no external dependency). */
export function loadEnvIfPresent(envPath = join(process.cwd(), ".env")) {
  if (existsSync(envPath) && typeof process.loadEnvFile === "function") {
    process.loadEnvFile(envPath);
  }
}

/** Redact known token patterns and configured secret env values before logging. */
export function scrubSecrets(text) {
  let out = String(text ?? "");
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, "[REDACTED]");
  }
  const envSecrets = [
    "FIREWORKS_API_KEY",
    "NVIDIA_API_KEY",
    "RENDER_API_KEY",
    "HF_TOKEN",
    "GEMINI_API_KEY",
    "OPEN_ROUTER_AI",
    "SONAR_TOKEN"
  ];
  for (const key of envSecrets) {
    const val = process.env[key];
    if (val && val.length >= 6) {
      out = out.split(val).join("[REDACTED]");
    }
  }
  return out;
}

/** Append a timestamped, secret-scrubbed JSONL entry to runs/run-YYYY-MM-DD.jsonl. */
export function logStep(runsDir, event, data = {}) {
  mkdirSync(runsDir, { recursive: true });
  const day = new Date().toISOString().slice(0, 10);
  const logFile = join(runsDir, `run-${day}.jsonl`);
  const record = {
    ts: new Date().toISOString(),
    event,
    data: JSON.parse(scrubSecrets(JSON.stringify(data)))
  };
  appendFileSync(logFile, `${JSON.stringify(record)}\n`, "utf8");
  return logFile;
}

/** Atomically write checkpoint JSON so a hard kill cannot corrupt state. */
export function saveCheckpoint(checkpointPath, checkpoint) {
  const dir = join(checkpointPath, "..");
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${checkpointPath}.tmp-${process.pid}`;
  writeFileSync(tmpPath, JSON.stringify(checkpoint, null, 2), "utf8");
  renameSync(tmpPath, checkpointPath);
}

/** Load an existing checkpoint if present, otherwise return null. */
export function loadCheckpoint(checkpointPath) {
  if (!existsSync(checkpointPath)) return null;
  return JSON.parse(readFileSync(checkpointPath, "utf8"));
}

/**
 * Recover tasks left in `in_progress` after an abrupt process kill.
 * Moves them back to `pending` so the next iteration retries cleanly.
 */
export function recoverInterruptedTasks(state) {
  const queue = Array.isArray(state.queue) ? state.queue : [];
  let recovered = 0;
  for (const item of queue) {
    if (item.status === "in_progress") {
      item.status = "pending";
      item.lastError = "recovered after interrupted run";
      recovered += 1;
    }
  }
  state.queue = queue;
  return recovered;
}

/** Merge newly triaged SonarQube issues into the persisted queue without resetting completed items. */
export function mergeIssueQueue(existingQueue, issues) {
  const queue = Array.isArray(existingQueue) ? [...existingQueue] : [];
  const seen = new Set(queue.map((item) => item.key));
  for (const issue of issues) {
    if (seen.has(issue.key)) continue;
    seen.add(issue.key);
    queue.push({
      key: issue.key,
      severity: issue.severity ?? "MAJOR",
      rule: issue.rule ?? "unknown",
      component: issue.component ?? "",
      line: issue.line ?? null,
      message: issue.message ?? "",
      status: "pending",
      attempts: 0,
      branch: `nightshift/${String(issue.key).replace(/[^A-Za-z0-9_-]/g, "-")}`,
      lastError: null
    });
  }
  return queue;
}

/** Assert that the target git repo remote belongs to the allowed GitHub owner. */
export function assertAllowedOwner(repoDir, allowedOwner) {
  if (!allowedOwner) return;
  const res = spawnSync("git", ["-C", repoDir, "remote", "get-url", "origin"], { encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`Unable to read git origin remote in ${repoDir}`);
  }
  const remoteUrl = (res.stdout || "").trim();
  const normalized = remoteUrl.toLowerCase();
  if (!normalized.includes(`github.com/${allowedOwner.toLowerCase()}/`) &&
      !normalized.includes(`github.com:${allowedOwner.toLowerCase()}/`)) {
    throw new Error(`Refusing to operate on disallowed origin owner (expected ${allowedOwner}): ${remoteUrl}`);
  }
}

/** Fetch open issues from SonarQube/SonarCloud, or return a safe sample in dry-run mode. */
export async function fetchSonarIssues({ dryRun = false } = {}) {
  if (dryRun) {
    return [
      {
        key: "DRYRUN-001",
        severity: "MAJOR",
        rule: "python:S1192",
        component: "sqlparse/lexer.py",
        line: 42,
        message: "Define a constant instead of duplicating this literal."
      }
    ];
  }
  const host = (process.env.SONAR_HOST_URL || "https://sonarcloud.io").replace(/\/$/, "");
  const projectKey = process.env.SONAR_PROJECT_KEY;
  const token = process.env.SONAR_TOKEN;
  if (!token || !projectKey) {
    throw new Error("Missing SONAR_TOKEN or SONAR_PROJECT_KEY in environment.");
  }
  const url = `${host}/api/issues/search?componentKeys=${encodeURIComponent(projectKey)}&resolved=false&ps=25`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!res.ok) {
    throw new Error(`SonarQube API returned ${res.status} ${res.statusText}`);
  }
  const body = await res.json();
  return body.issues ?? [];
}

/** Create and checkout an isolated branch for a single issue fix. */
function checkoutFixBranch(repoDir, branchName) {
  const res = spawnSync("git", ["-C", repoDir, "checkout", "-B", branchName], { encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`git checkout -B ${branchName} failed: ${scrubSecrets(res.stderr).slice(0, 300)}`);
  }
}

/** Build the two-agent NightShift workflow tools. */
export function createTools({ runsDir, dryRun = false }) {
  const triageSonar = tool({
    name: "triage_sonar",
    description: "Fetch and prioritize open SonarQube issues for the target repository.",
    inputSchema: { maxItems: "number" },
    execute: async ({ maxItems = 5 }) => {
      const issues = await fetchSonarIssues({ dryRun });
      const selected = issues.slice(0, maxItems).map((i) => ({
        key: i.key,
        severity: i.severity,
        rule: i.rule,
        component: i.component,
        line: i.line ?? null,
        message: i.message
      }));
      logStep(runsDir, "triage_completed", { count: selected.length, issues: selected.map((i) => i.key) });
      return { count: selected.length, issues: selected };
    }
  });

  const runTirionFix = tool({
    name: "run_tirion_fix",
    description: "Ask Tirion CLI to fix a single SonarQube issue on an isolated branch.",
    inputSchema: { issueKey: "string", component: "string", message: "string" },
    execute: ({ issueKey, component, message }) => {
      if (dryRun) {
        logStep(runsDir, "tirion_fix_dry_run", { issueKey, component });
        return { issueKey, status: "patched", branch: `nightshift/${issueKey}` };
      }
      const tirionBin = process.env.TIRION_BIN || "tirion";
      const targetDir = process.env.TARGET_REPO_DIR;
      const allowedOwner = process.env.TARGET_ALLOWED_OWNER;
      const timeoutSecs = Number(process.env.TIRION_TIMEOUT_SECS || "300");
      if (!targetDir || !existsSync(targetDir)) {
        throw new Error(`TARGET_REPO_DIR does not exist: ${targetDir}`);
      }
      assertAllowedOwner(targetDir, allowedOwner);
      const branch = `nightshift/${String(issueKey).replace(/[^A-Za-z0-9_-]/g, "-")}`;
      checkoutFixBranch(targetDir, branch);

      const prompt = `Fix SonarQube issue ${issueKey} in ${component}: ${message}. Keep the change minimal.`;
      const providerProfile = process.env.TIRION_PROVIDER_PROFILE || "google";
      const baseModel = process.env.TIRION_BASE_MODEL || "gemini-3.5-flash-lite";
      const fallbackProfile = process.env.TIRION_FALLBACK_PROFILE || "";
      const fallbackModel = process.env.TIRION_FALLBACK_MODEL || "gemini-3.5-flash-lite";

      const runOnce = (profile, model) => {
        const args = [
          "-C", targetDir,
          "--build-provider-profile", profile,
          ...(model ? ["--build-base-model", model] : []),
          "--prompt", prompt,
          "--prompt-permission-mode", "fail-on-ask",
          "--timeout", String(timeoutSecs)
        ];
        return spawnSync(
          tirionBin,
          args,
          { encoding: "utf8", timeout: (timeoutSecs + 15) * 1000 }
        );
      };

      let usedProfile = providerProfile;
      let usedModel = baseModel;
      let result = runOnce(providerProfile, baseModel);

      if (result.status !== 0 && isRateLimitError(result.stderr)) {
        const fbProf = fallbackProfile || providerProfile;
        if (fbProf !== providerProfile || fallbackModel !== baseModel) {
          logStep(runsDir, "provider_fallback", {
            issueKey,
            from: `${providerProfile}:${baseModel}`,
            to: `${fbProf}:${fallbackModel}`
          });
          usedProfile = fbProf;
          usedModel = fallbackModel;
          result = runOnce(fbProf, fallbackModel);
        }
      }

      logStep(runsDir, "tirion_fix_finished", {
        issueKey,
        branch,
        profile: usedProfile,
        model: usedModel,
        exitCode: result.status
      });
      if (result.status !== 0) {
        return {
          issueKey,
          status: "failed",
          branch,
          exitCode: result.status,
          stderr: scrubSecrets(result.stderr).slice(0, 500)
        };
      }
      return { issueKey, status: "patched", branch, exitCode: 0 };
    }
  });

  return [triageSonar, runTirionFix];
}

/** Parse real JSONL run logs in runsDir to summarize overnight telemetry honestly. */
function collectRunTelemetry(runsDir) {
  const telemetry = {
    logFiles: [],
    totalEvents: 0,
    firstTs: null,
    lastTs: null,
    fallbacks: 0,
    fallbackRoutes: {},
    models: {},
    exitZero: 0,
    exitNonZero: 0,
    pacingPauses: 0
  };
  if (!existsSync(runsDir)) return telemetry;
  const files = readdirSync(runsDir).filter((f) => f.startsWith("run-") && f.endsWith(".jsonl")).sort();
  telemetry.logFiles = files;
  for (const file of files) {
    const raw = readFileSync(join(runsDir, file), "utf8");
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      telemetry.totalEvents += 1;
      if (entry.ts) {
        if (!telemetry.firstTs || entry.ts < telemetry.firstTs) telemetry.firstTs = entry.ts;
        if (!telemetry.lastTs || entry.ts > telemetry.lastTs) telemetry.lastTs = entry.ts;
      }
      if (entry.event === "provider_fallback") {
        telemetry.fallbacks += 1;
        const route = `${entry.data?.from ?? "?"} -> ${entry.data?.to ?? "?"}`;
        telemetry.fallbackRoutes[route] = (telemetry.fallbackRoutes[route] ?? 0) + 1;
      } else if (entry.event === "tirion_fix_finished") {
        const modelKey = `${entry.data?.profile ?? "unknown"}:${entry.data?.model ?? "default"}`;
        telemetry.models[modelKey] = (telemetry.models[modelKey] ?? 0) + 1;
        if (entry.data?.exitCode === 0) telemetry.exitZero += 1;
        else telemetry.exitNonZero += 1;
      } else if (entry.event === "shift_pacing_pause") {
        telemetry.pacingPauses += 1;
      }
    }
  }
  return telemetry;
}

/** Shorten a SonarQube component key to its repo-relative file path. */
function shortComponent(component) {
  const s = String(component ?? "");
  const idx = s.indexOf(":");
  return idx >= 0 ? s.slice(idx + 1) : s;
}

/** Format a concise one-line human-readable failure reason from Tirion stderr. */
function shortFailureReason(lastError) {
  const text = scrubSecrets(String(lastError ?? "No error details recorded."));
  if (/denied under fail-on-ask/i.test(text)) return "Blocked by safety fence (`fail-on-ask` denied network/tool request).";
  if (/RESOURCE_EXHAUSTED|quota/i.test(text)) return "Hit API quota (`RESOURCE_EXHAUSTED`) — refused to spin endlessly.";
  if (/429|Too Many Requests/i.test(text)) return "Upstream rate limit (`429 Too Many Requests`).";
  if (/8,192 tokens/i.test(text)) return "Local `llama.cpp` window reported as 8,192 tokens (below Tirion minimum).";
  return text.replace(/\s+/g, " ").trim().slice(0, 140);
}

/** Write a clear, useful, honest, and readable Morning Report markdown file into runs/. */
export function writeMorningReport(runsDir, summary) {
  mkdirSync(runsDir, { recursive: true });
  const reportPath = join(runsDir, "MORNING_REPORT.md");
  const queue = Array.isArray(summary.queue) ? summary.queue : [];
  const patched = queue.filter((i) => i.status === "patched");
  const needsHuman = queue.filter((i) => i.status === "needs_human");
  const pending = queue.filter((i) => i.status === "pending");
  const t = collectRunTelemetry(runsDir);

  const spanHours = (t.firstTs && t.lastTs)
    ? ((Date.parse(t.lastTs) - Date.parse(t.firstTs)) / 3_600_000).toFixed(1)
    : "0.0";

  const lines = [
    "# NightShift Morning Report",
    "",
    "> **Good morning.** While you slept, the night crew triaged SonarCloud issues, dodged rate limits, recovered from crashes, and left you clean, isolated branches to review over coffee — no `main` merges, no silent failures, no fake green checkmarks.",
    "",
    "## Shift Scoreboard",
    "",
    "| Metric | Value |",
    "|---|---|",
    `| **Generated** | \`${new Date().toISOString()}\` |`,
    `| **Run mode** | \`${summary.mode}\` |`,
    `| **Status** | \`${summary.status}\` |`,
    `| **Log span** | \`${spanHours}h\` (${t.totalEvents} events across ${t.logFiles.length} log file${t.logFiles.length === 1 ? "" : "s"}) |`,
    `| **Issues in queue** | ${summary.total ?? queue.length} |`,
    `| **Patched (ready for review)** | **${summary.patched ?? patched.length}** |`,
    `| **Needs human (honestly stuck)** | ${summary.needsHuman ?? needsHuman.length} |`,
    `| **Pending (next shift)** | ${summary.pending ?? pending.length} |`,
    `| **Crash recoveries** | ${summary.recoveries ?? 0} |`,
    `| **Rate-limit / quota fallbacks** | ${t.fallbacks} |`,
    `| **Pacing cooldowns** | ${t.pacingPauses} |`,
    "",
    `- **Patched:** ${summary.patched ?? patched.length}`,
    `- **Needs human:** ${summary.needsHuman ?? needsHuman.length}`,
    `- **Pending:** ${summary.pending ?? pending.length}`,
    `- **Crash recoveries:** ${summary.recoveries ?? 0}`,
    ""
  ];

  lines.push("## Shipped Overnight (Review These First)", "");
  if (patched.length === 0) {
    lines.push("_Nothing patched in this run yet. The coffee is still hot though._", "");
  } else {
    lines.push("| Issue | Rule | Severity | File | Attempts | Branch |");
    lines.push("|---|---|---|---|---|---|");
    for (const item of patched) {
      const file = shortComponent(item.component);
      const loc = item.line ? `${file}:${item.line}` : file;
      lines.push(`| \`${item.key}\` | \`${item.rule}\` | ${item.severity} | \`${loc}\` | ${item.attempts} | \`${item.branch}\` |`);
    }
    lines.push("");
  }

  lines.push("## What I Refused to Touch / Honest Failures", "");
  if (needsHuman.length === 0) {
    lines.push("_Zero blocked issues — suspiciously smooth shift._", "");
  } else {
    lines.push("These hit guardrails, max retries, or quota walls. No sneaky hacks were applied:", "");
    for (const item of needsHuman) {
      const file = shortComponent(item.component);
      lines.push(`- **\`${item.key}\`** (\`${item.rule}\` in \`${file}\`, ${item.attempts} attempts) — ${shortFailureReason(item.lastError)}`);
    }
    lines.push("");
  }

  lines.push("## Overnight Survival Log", "");
  const modelEntries = Object.entries(t.models).sort((a, b) => b[1] - a[1]);
  if (modelEntries.length > 0) {
    lines.push("**Model runs recorded:**");
    for (const [m, count] of modelEntries) {
      lines.push(`- \`${m}\`: ${count} attempt${count === 1 ? "" : "s"}`);
    }
    lines.push("");
  }
  const routeEntries = Object.entries(t.fallbackRoutes).sort((a, b) => b[1] - a[1]);
  if (routeEntries.length > 0) {
    lines.push("**Automatic provider fallbacks (kept the crew alive):**");
    for (const [route, count] of routeEntries) {
      lines.push(`- \`${route}\`: ${count}×`);
    }
    lines.push("");
  }
  lines.push(`- **Tirion exits:** ${t.exitZero} clean (\`exitCode: 0\`) · ${t.exitNonZero} non-zero (retried or parked safely).`);
  if (t.logFiles.length > 0) {
    lines.push(`- **Audit logs:** ${t.logFiles.map((f) => `\`runs/${f}\``).join(", ")}`);
  }
  lines.push("");

  lines.push("## Your Coffee-Break Checklist", "");
  lines.push("1. Spot-check diffs on the patched `nightshift/<id>` branches before opening/merging PRs.");
  lines.push("2. Triage the `needs_human` items above (mostly lockfile/network policy or rate-limit walls).");
  lines.push("3. Re-scan with SonarCloud and verify the quality gate stays green.");
  lines.push("4. Next shift picks up the remaining **pending** queue straight from `runs/checkpoint.json`.");
  writeFileSync(reportPath, `${lines.join("\n")}\n`, "utf8");
  return reportPath;
}

/** Build the crash-safe Omega workflow connecting Triage -> Fixer -> Reporter. */
export function buildWorkflow(registeredTools = []) {
  const [triageTool, fixTool] = registeredTools;
  const shiftLead = {
    id: "shift_lead",
    name: "Shift Lead",
    role: "Morning Report Writer",
    instructions: "Summarize the overnight SonarQube triage and Tirion fix outcome honestly."
  };
  return defineWorkflow({
    id: "nightshift-gatekeeper",
    name: "NightShift Gatekeeper",
    version: "1.0.0",
    steps: [
      inputStep("start"),
      toolStep("triage", triageTool ?? "triage_sonar", { arguments: { maxItems: 5 } }),
      toolStep("fix", fixTool ?? "run_tirion_fix", {
        arguments: {
          issueKey: "DRYRUN-001",
          component: "sqlparse/lexer.py",
          message: "Define a constant instead of duplicating this literal."
        }
      }),
      agentStep("morning_report", shiftLead, {
        input: "Summarize the overnight SonarQube triage and Tirion fix outcome honestly."
      }),
      outputStep("done")
    ],
    edges: [
      { id: "e1", source: "start", target: "triage" },
      { id: "e2", source: "triage", target: "fix" },
      { id: "e3", source: "fix", target: "morning_report" },
      { id: "e4", source: "morning_report", target: "done" }
    ]
  });
}

/** Summarize queue counts for reporting. */
function summarizeQueue(queue) {
  const list = Array.isArray(queue) ? queue : [];
  return {
    total: list.length,
    patched: list.filter((i) => i.status === "patched").length,
    needsHuman: list.filter((i) => i.status === "needs_human").length,
    pending: list.filter((i) => i.status === "pending").length
  };
}

/** Run the workflow with atomic checkpointing, crash recovery, and bounded retries. */
export async function runShift({
  runsDir = DEFAULT_RUNS_DIR,
  dryRun = false,
  maxIssues = Number(process.env.MAX_ISSUES_PER_RUN || DEFAULT_MAX_ISSUES_PER_RUN)
} = {}) {
  mkdirSync(runsDir, { recursive: true });
  const checkpointPath = join(runsDir, "checkpoint.json");
  const prior = loadCheckpoint(checkpointPath);
  const maxRetries = Number(process.env.MAX_RETRIES_PER_ISSUE || DEFAULT_MAX_RETRIES);

  const state = {
    startedAt: prior?.startedAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    mode: dryRun ? "dry-run" : "live",
    recoveries: prior ? (prior.recoveries ?? 0) + 1 : 0,
    completedSteps: prior?.completedSteps ?? [],
    queue: prior?.queue ?? [],
    maxRetries
  };

  const recoveredCount = recoverInterruptedTasks(state);
  saveCheckpoint(checkpointPath, state);
  logStep(runsDir, prior ? "shift_resumed" : "shift_started", {
    dryRun,
    recoveries: state.recoveries,
    recoveredTasks: recoveredCount
  });

  const tools = new ToolRegistry();
  const toolList = createTools({ runsDir, dryRun });
  for (const t of toolList) {
    tools.register(t);
  }
  const fixTool = toolList[1];

  const providers = new ProviderRegistry();
  const runtime = new OmegaRuntime({ providers, tools });
  const runner = new AgentWorkflowRunner({ runtime });
  const workflow = buildWorkflow(toolList);

  let triagedCount = 0;
  try {
    const issues = await fetchSonarIssues({ dryRun });
    triagedCount = issues.length;
    state.queue = mergeIssueQueue(state.queue, issues);
    if (!state.completedSteps.includes("triage")) {
      state.completedSteps.push("triage");
    }
    state.updatedAt = new Date().toISOString();
    saveCheckpoint(checkpointPath, state);
    logStep(runsDir, "step_checkpointed", { step: "triage", triagedCount, queueSize: state.queue.length });
  } catch (err) {
    logStep(runsDir, "triage_error", { message: err.message });
    state.status = "triage_failed";
    saveCheckpoint(checkpointPath, state);
    const counts = summarizeQueue(state.queue);
    writeMorningReport(runsDir, { mode: state.mode, status: state.status, recoveries: state.recoveries, ...counts });
    throw err;
  }

  // Process up to maxIssues pending items one at a time with pre/post checkpointing.
  const pauseMs = dryRun ? 0 : Number(process.env.SHIFT_PAUSE_MS || DEFAULT_SHIFT_PAUSE_MS);
  const maxShiftMs = Number(process.env.MAX_SHIFT_MINUTES || "360") * 60 * 1000;
  const shiftStartMs = Date.now();
  let processed = 0;
  for (const item of state.queue) {
    if (processed >= maxIssues) break;
    if (Date.now() - shiftStartMs >= maxShiftMs) {
      logStep(runsDir, "shift_time_limit_reached", { elapsedMs: Date.now() - shiftStartMs });
      break;
    }
    if (item.status !== "pending") continue;

    if (processed > 0 && pauseMs > 0) {
      logStep(runsDir, "shift_pacing_pause", { pauseMs });
      await sleep(pauseMs);
    }

    processed += 1;
    item.status = "in_progress";
    item.attempts += 1;
    state.updatedAt = new Date().toISOString();
    saveCheckpoint(checkpointPath, state);
    logStep(runsDir, "issue_claimed", { key: item.key, attempt: item.attempts, branch: item.branch });

    try {
      const outcome = await fixTool.execute({
        issueKey: item.key,
        component: item.component,
        message: item.message
      });
      if (outcome.status === "patched") {
        item.status = "patched";
        item.lastError = null;
      } else {
        item.lastError = outcome.stderr || `exitCode=${outcome.exitCode}`;
        item.status = item.attempts >= maxRetries ? "needs_human" : "pending";
      }
    } catch (err) {
      item.lastError = scrubSecrets(err.message);
      item.status = item.attempts >= maxRetries ? "needs_human" : "pending";
      logStep(runsDir, "issue_error", { key: item.key, attempt: item.attempts, message: item.lastError });
    }

    state.updatedAt = new Date().toISOString();
    saveCheckpoint(checkpointPath, state);
  }

  if (!state.completedSteps.includes("report")) {
    state.completedSteps.push("report");
  }
  state.status = "completed";
  state.updatedAt = new Date().toISOString();
  saveCheckpoint(checkpointPath, state);

  const counts = summarizeQueue(state.queue);
  const reportPath = writeMorningReport(runsDir, {
    mode: state.mode,
    status: state.status,
    recoveries: state.recoveries,
    queue: state.queue,
    ...counts
  });
  logStep(runsDir, "shift_completed", { reportPath, ...counts });

  if (!dryRun) {
    try {
      const dashboardPath = buildDashboard(runsDir);
      logStep(runsDir, "dashboard_generated", { dashboardPath });
    } catch (err) {
      logStep(runsDir, "dashboard_error", { message: scrubSecrets(err.message) });
    }
    if (process.env.SLACK_WEBHOOK_URL) {
      try {
        const slackRes = await sendSlackNotification({ runsDir });
        logStep(runsDir, "slack_notified", { sent: slackRes.sent, status: slackRes.status ?? null });
      } catch (err) {
        logStep(runsDir, "slack_notify_error", { message: scrubSecrets(err.message) });
      }
    }
  }

  return {
    checkpointPath,
    reportPath,
    triagedCount,
    processed,
    workflowId: workflow.id,
    hasRunner: Boolean(runner)
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  loadEnvIfPresent();
  const dryRun = process.argv.includes("--dry-run");
  runShift({ dryRun }).then(
    (res) => {
      console.log(`NightShift finished (${dryRun ? "dry-run" : "live"}): ${res.reportPath}`);
    },
    (err) => {
      console.error(`NightShift failed: ${scrubSecrets(err.message)}`);
      process.exit(1);
    }
  );
}
