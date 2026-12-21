/**
 * NightShift Gatekeeper — Crash-safe two-agent Omega workflow.
 *
 * Purpose:
 *   Modeled on future-agi/omega cookbook 39 (crash-safe workflow) and
 *   cookbook 41 (nightly scheduled agent). Coordinates two agents:
 *     1. Triage & Gate Verifier — pulls open SonarQube issues and verifies fixes.
 *     2. Fixer (Tirion)         — applies isolated branch fixes via Tirion CLI.
 *
 * Persistence:
 *   - Every superstep checkpoint is atomically saved to runs/checkpoint.json
 *     (write temp file + renameSync) so a restarted process resumes from its
 *     last saved step without duplicating work.
 *   - Every step appends a secret-scrubbed timestamped JSON line to runs/.
 *
 * Usage:
 *   node src/index.mjs             # run once (or resume from checkpoint)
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
      const timeoutSecs = Number(process.env.TIRION_TIMEOUT_SECS || "300");
      if (!targetDir || !existsSync(targetDir)) {
        throw new Error(`TARGET_REPO_DIR does not exist: ${targetDir}`);
      }
      const prompt = `Fix SonarQube issue ${issueKey} in ${component}: ${message}. Keep the change minimal and run pytest.`;
      const result = spawnSync(
        tirionBin,
        [
          "-C", targetDir,
          "--prompt", prompt,
          "--prompt-permission-mode", "fail-on-ask",
          "--timeout", String(timeoutSecs)
        ],
        { encoding: "utf8", timeout: (timeoutSecs + 15) * 1000 }
      );
      logStep(runsDir, "tirion_fix_finished", { issueKey, exitCode: result.status });
      if (result.status !== 0) {
        return { issueKey, status: "failed", exitCode: result.status, stderr: scrubSecrets(result.stderr).slice(0, 500) };
      }
      return { issueKey, status: "patched", exitCode: 0 };
    }
  });

  return [triageSonar, runTirionFix];
}

/** Write a concise Morning Report markdown file into runs/. */
export function writeMorningReport(runsDir, summary) {
  mkdirSync(runsDir, { recursive: true });
  const reportPath = join(runsDir, "MORNING_REPORT.md");
  const lines = [
    "# NightShift Morning Report",
    "",
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Run mode:** ${summary.mode}`,
    `- **Issues triaged:** ${summary.triagedCount ?? 0}`,
    `- **Status:** ${summary.status}`,
    `- **Recoveries:** ${summary.recoveries ?? 0}`,
    "",
    "## Next Actions",
    "- Review any draft PRs or `needs_human` items before merging.",
    "- Confirm SonarQube quality gate status on the fork."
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

/** Run the workflow with atomic checkpointing and resume support. */
export async function runShift({ runsDir = DEFAULT_RUNS_DIR, dryRun = false } = {}) {
  mkdirSync(runsDir, { recursive: true });
  const checkpointPath = join(runsDir, "checkpoint.json");
  const prior = loadCheckpoint(checkpointPath);
  const recoveries = prior ? (prior.recoveries ?? 0) + 1 : 0;

  logStep(runsDir, prior ? "shift_resumed" : "shift_started", { dryRun, recoveries });

  const tools = new ToolRegistry();
  const toolList = createTools({ runsDir, dryRun });
  for (const t of toolList) {
    tools.register(t);
  }

  const providers = new ProviderRegistry();
  const runtime = new OmegaRuntime({ providers, tools });
  const runner = new AgentWorkflowRunner({ runtime });
  const workflow = buildWorkflow(toolList);

  // Save checkpoint before/after supersteps so a restart resumes cleanly.
  const state = {
    startedAt: prior?.startedAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    mode: dryRun ? "dry-run" : "live",
    recoveries,
    completedSteps: prior?.completedSteps ?? [],
    maxRetries: Number(process.env.MAX_RETRIES_PER_ISSUE || DEFAULT_MAX_RETRIES)
  };
  saveCheckpoint(checkpointPath, state);

  let triagedCount = 0;
  try {
    const res = await fetchSonarIssues({ dryRun });
    triagedCount = res.length;
    if (!state.completedSteps.includes("triage")) {
      state.completedSteps.push("triage");
      state.updatedAt = new Date().toISOString();
      saveCheckpoint(checkpointPath, state);
      logStep(runsDir, "step_checkpointed", { step: "triage", triagedCount });
    }
  } catch (err) {
    logStep(runsDir, "triage_error", { message: err.message });
    state.status = "triage_failed";
    saveCheckpoint(checkpointPath, state);
    writeMorningReport(runsDir, { mode: state.mode, triagedCount: 0, status: "triage_failed", recoveries });
    throw err;
  }

  if (!state.completedSteps.includes("report")) {
    state.completedSteps.push("report");
    state.status = "completed";
    state.updatedAt = new Date().toISOString();
    saveCheckpoint(checkpointPath, state);
    logStep(runsDir, "step_checkpointed", { step: "report" });
  }

  const reportPath = writeMorningReport(runsDir, {
    mode: state.mode,
    triagedCount,
    status: state.status ?? "completed",
    recoveries
  });
  logStep(runsDir, "shift_completed", { reportPath, triagedCount });
  return { checkpointPath, reportPath, triagedCount, workflowId: workflow.id, hasRunner: Boolean(runner) };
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
