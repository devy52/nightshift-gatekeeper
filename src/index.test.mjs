import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadCheckpoint, runShift, saveCheckpoint, scrubSecrets } from "./index.mjs";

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

test("runShift dry-run resumes from prior checkpoint and writes timestamped log + report", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nightshift-run-"));
  try {
    const first = await runShift({ runsDir: dir, dryRun: true });
    assert.equal(first.triagedCount, 1);

    const second = await runShift({ runsDir: dir, dryRun: true });
    const cp = loadCheckpoint(second.checkpointPath);
    assert.equal(cp.recoveries, 1);
    assert.ok(cp.completedSteps.includes("triage"));

    const files = readdirSync(dir);
    assert.ok(files.some((f) => f.startsWith("run-") && f.endsWith(".jsonl")));
    assert.ok(files.includes("MORNING_REPORT.md"));
    const report = readFileSync(join(dir, "MORNING_REPORT.md"), "utf8");
    assert.match(report, /NightShift Morning Report/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
