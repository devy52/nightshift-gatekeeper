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
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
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

/** Write an honest Morning Report markdown file into runs/. */
export function writeMorningReport(runsDir, summary) {
  mkdirSync(runsDir, { recursive: true });
  const reportPath = join(runsDir, "MORNING_REPORT.md");
  const lines = [
    "# NightShift Morning Report",
    "",
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Run mode:** ${summary.mode}`,
    `- **Status:** ${summary.status}`,
    `- **Issues in queue:** ${summary.total ?? 0}`,
    `- **Patched:** ${summary.patched ?? 0}`,
    `- **Needs human:** ${summary.needsHuman ?? 0}`,
    `- **Pending:** ${summary.pending ?? 0}`,
    `- **Crash recoveries:** ${summary.recoveries ?? 0}`,
    "",
    "## Next Actions",
    "- Review any patched branches or `needs_human` items before merging.",
    "- Confirm SonarQube quality gate status after rescans."
  ];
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
    ...counts
  });
  logStep(runsDir, "shift_completed", { reportPath, ...counts });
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
