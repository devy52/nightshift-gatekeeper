import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  isRateLimitError,
  loadCheckpoint,
  mergeIssueQueue,
  recoverInterruptedTasks,
  runShift,
  saveCheckpoint,
  scrubSecrets
} from "./index.mjs";

test("isRateLimitError detects quota and 429 responses", () => {
  assert.equal(isRateLimitError("Google rejected request (RESOURCE_EXHAUSTED)"), true);
  assert.equal(isRateLimitError("OpenRouter 429 Too Many Requests"), true);
  assert.equal(isRateLimitError("SyntaxError: unexpected token"), false);
});

test("scrubSecrets redacts known token formats", () => {
  const sample = "token=fw_abc123456 Bearer eyJ.foo.bar gho_xyz987654";
  const clean = scrubSecrets(sample);
  assert.doesNotMatch(clean, /fw_abc123456/);
  assert.doesNotMatch(clean, /gho_xyz987654/);
  assert.match(clean, /\[REDACTED\]/);
});

test("saveCheckpoint and loadCheckpoint persist state atomically", () => {
  const dir = mkdtempSync(join(tmpdir(), "nightshift-cp-"));
  try {
    const file = join(dir, "checkpoint.json");
    saveCheckpoint(file, { completedSteps: ["triage"], recoveries: 0 });
    const loaded = loadCheckpoint(file);
    assert.deepEqual(loaded.completedSteps, ["triage"]);
    assert.equal(loaded.recoveries, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("recoverInterruptedTasks requeues in_progress items after a kill", () => {
  const state = {
    queue: [
      { key: "A-1", status: "in_progress", attempts: 1, lastError: null },
      { key: "A-2", status: "patched", attempts: 1, lastError: null }
    ]
  };
  const count = recoverInterruptedTasks(state);
  assert.equal(count, 1);
  assert.equal(state.queue[0].status, "pending");
  assert.equal(state.queue[0].attempts, 1);
  assert.equal(state.queue[1].status, "patched");
});

test("mergeIssueQueue skips duplicate issue keys", () => {
  const existing = [{ key: "A-1", status: "patched", attempts: 1 }];
  const merged = mergeIssueQueue(existing, [
    { key: "A-1", severity: "MAJOR", component: "a.py" },
    { key: "A-2", severity: "CRITICAL", component: "b.py" }
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].status, "patched");
  assert.equal(merged[1].status, "pending");
});

test("runShift dry-run resumes from prior checkpoint and writes timestamped log + report", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nightshift-run-"));
  try {
    const first = await runShift({ runsDir: dir, dryRun: true });
    assert.equal(first.triagedCount, 1);
    assert.equal(first.processed, 1);

    const second = await runShift({ runsDir: dir, dryRun: true });
    const cp = loadCheckpoint(second.checkpointPath);
    assert.equal(cp.recoveries, 1);
    assert.equal(second.processed, 0);
    assert.ok(cp.completedSteps.includes("triage"));

    const files = readdirSync(dir);
    assert.ok(files.some((f) => f.startsWith("run-") && f.endsWith(".jsonl")));
    assert.ok(files.includes("MORNING_REPORT.md"));
    const report = readFileSync(join(dir, "MORNING_REPORT.md"), "utf8");
    assert.match(report, /NightShift Morning Report/);
    assert.match(report, /\*\*Patched:\*\* 1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
