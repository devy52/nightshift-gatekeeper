> **Docs:** [README](../README.md) · [PRD](PRD.md) · [TRD](TRD.md) · **DESIGN** · [ARCHITECTURE](ARCHITECTURE.md) · [FLOWS](FLOWS.md) · [CODEBASE_MAP](CODEBASE_MAP.md) · [DECISIONS](DECISIONS.md) · [TASKS](TASKS.md) · [GUARDRAILS](GUARDRAILS.md) · [TESTS-INSTRUCTIONS](TESTS-INSTRUCTIONS.md)

# Design Document — NightShift Gatekeeper

---

## 1. Design Principles

1. **One issue, one branch, one verdict.** Never bundle unrelated edits into a giant unreviewable PR.
2. **Verify before claiming.** Passing `pytest` alone is insufficient; SonarQube MUST confirm the targeted issue is resolved and no new blocker/critical issues were introduced.
3. **Crash-first state machine.** Assume the process can be killed on any line. Persist intent *before* running external tools and record outcomes *after*.
4. **Honest Morning Report over vanity metrics.** Refusals, flaky retries, and crash recoveries are first-class features — not hidden errors.
5. **Minimal custom code (Ponytail ladder).** Use stdlib (`sqlite3`, `json`, `subprocess`, `pathlib`, `re`), existing CLIs (`gh`, `git`, `pytest`, `tirion`), and **Omega** rather than custom frameworks or databases.

## 2. Task State Machine

Every triaged SonarQube issue is tracked in `tasks` with deterministic transitions:

```mermaid
stateDiagram-v2
    [*] --> pending: Triage imports issue
    pending --> in_progress: Claimed by worker
    pending --> skipped: Excluded by guardrail / already fixed
    in_progress --> testing: Tirion exit 0 & diff passes guardrails
    in_progress --> in_progress: Retry (attempts < max_retries)
    in_progress --> needs_human: Guardrail violation / max retries / timeout
    testing --> verifying: pytest passes
    testing --> in_progress: pytest fails (feedback to Tirion, attempts < max_retries)
    testing --> needs_human: pytest fails & max retries reached
    verifying --> pr_opened: SonarQube issue resolved & no new critical issues
    verifying --> in_progress: Gate/issue still failing (diagnostics to Tirion, attempts < max_retries)
    verifying --> needs_human: Gate failing & max retries reached
    pr_opened --> [*]
    needs_human --> [*]
    skipped --> [*]
```

## 3. SQLite Schema (`state/nightshift.db`)

### `runs`
| Column | Type | Purpose |
|---|---|---|
| `run_id` | TEXT PK | UUID/timestamp ID for the shift run |
| `started_at` | TEXT | ISO-8601 UTC start |
| `ended_at` | TEXT | ISO-8601 UTC finish (nullable while active) |
| `base_commit` | TEXT | Target fork `master` SHA frozen at shift start |
| `status` | TEXT | `running` / `completed` / `aborted` / `recovered` |
| `recovery_count` | INTEGER | Number of crash recoveries observed |
| `baseline_metrics_json` | TEXT | SonarQube snapshot before shift |
| `final_metrics_json` | TEXT | SonarQube snapshot after shift |

### `tasks`
| Column | Type | Purpose |
|---|---|---|
| `task_id` | TEXT PK | SonarQube issue key (idempotent upsert key) |
| `run_id` | TEXT FK | Owning shift run |
| `rule` | TEXT | SonarQube rule ID (e.g. `python:S3776`) |
| `severity` | TEXT | `BLOCKER` / `CRITICAL` / `MAJOR` / `MINOR` / `INFO` |
| `issue_type` | TEXT | `BUG` / `VULNERABILITY` / `CODE_SMELL` / `SECURITY_HOTSPOT` |
| `file_path` | TEXT | Relative path in target repo |
| `line` | INTEGER | Reported line number |
| `message` | TEXT | SonarQube message |
| `status` | TEXT | State machine enum above |
| `branch_name` | TEXT | `nightshift/<sanitized-issue-key>` |
| `attempts` | INTEGER | Completed fix attempts |
| `last_error` | TEXT | Most recent failure diagnostics (truncated & scrubbed) |
| `pr_url` | TEXT | Draft PR URL on fork when `pr_opened` |
| `updated_at` | TEXT | ISO-8601 UTC last transition |

### `events`
Mirrors structured state transitions and recovery breadcrumbs for fast SQL reporting alongside `logs/run.jsonl`.

## 4. Crash Recovery Design ("Pull-the-Plug" Test)

On startup, `recover_interrupted_tasks()`:

1. Queries all tasks in `in_progress`, `testing`, or `verifying`.
2. Checks whether `pr_url` already exists on the user's fork via `gh pr list --head <branch_name> --json url` (prevents duplicate PRs if killed right after PR creation).
   - If a PR exists → mark `pr_opened`, save `pr_url`, log `recovery_pr_reconciled`.
3. Otherwise checks git status/branch in the target working tree:
   - If `attempts >= max_retries` → reset working tree to clean `base_commit`, mark `needs_human`.
   - If `attempts < max_retries` → reset working tree cleanly to `base_commit` (discarding partial/corrupt edits), keep `attempts`, move task back to `pending` (with priority) so the worker resumes that exact item next without losing progress on completed items, and log `recovery_requeued`.
4. Increments `runs.recovery_count`.

**Why reset to `base_commit` instead of trusting half-written diffs?** A `SIGKILL` during file editing or `tirion` execution can leave truncated files or detached HEAD. Re-running from `base_commit` with the preserved `last_error` is deterministic and safe.

## 5. Triage Prioritization

1. Exclude files/rules configured in `guardrails.denylist` (e.g., generated files, license headers, `setup`/packaging configs unless explicitly allowed).
2. Sort order: `BLOCKER` → `CRITICAL` → `MAJOR` → `MINOR`; tie-break by `VULNERABILITY` / `BUG` → `SECURITY_HOTSPOT` → `CODE_SMELL`, then file path for deterministic execution.
3. Skip issues whose rule is unsupported for safe automated edits (logged explicitly in Morning Report under *Refused / Skipped*).

## 6. Morning Report Format

`reports/MORNING_REPORT.md` sections:
1. **Shift TL;DR** — Duration, target repo & commit SHA, draft PRs opened, refused/blocked count, crash recoveries, overall verdict.
2. **SonarQube Delta Table** — Before → After (`bugs`, `vulnerabilities`, `security_hotspots`, `code_smells`, `coverage`, `quality_gate`).
3. **Shipped Draft PRs** — Issue key, rule, severity, file, attempts, PR link, verification evidence.
4. **What I Refused to Touch (and Why)** — Exhausted retries, guardrail trips, risky rules, truncated diagnostics.
5. **Incident & Recovery Log** — Every hard kill / timeout / crash recovery timestamp and action taken.
6. **Honest Limitations & Next Human Actions** — Concrete checklist for the developer over morning coffee.

`reports/morning_report.html` renders the same structured data into a single self-contained static HTML page (no external JS dependencies) for demo screenshots and easy browsing.

## 7. Run Log Schema (`logs/run.jsonl`)

One JSON object per line:
```json
{
  "ts": "2026-12-22T22:14:05Z",
  "run_id": "shift-20261222-220000",
  "agent": "gate_verifier",
  "task_id": "AYx123...",
  "event": "sonar_gate_checked",
  "attempt": 1,
  "duration_ms": 14230,
  "status": "fail",
  "summary": "Issue python:S3776 still open; cognitive complexity 18 > 15",
  "meta": {"new_issues": 0, "pytest_passed": true}
}
```
All text fields pass through `scrub_secrets()` before writing.
