> **Docs:** [README](../README.md) · **PRD** · [TRD](TRD.md) · [DESIGN](DESIGN.md) · [ARCHITECTURE](ARCHITECTURE.md) · [FLOWS](FLOWS.md) · [CODEBASE_MAP](CODEBASE_MAP.md) · [DECISIONS](DECISIONS.md) · [TASKS](TASKS.md) · [GUARDRAILS](GUARDRAILS.md) · [TESTS-INSTRUCTIONS](TESTS-INSTRUCTIONS.md)

# Product Requirements Document (PRD) — NightShift Gatekeeper

**Date:** 2026-12-20  
**Event:** WeMakeDevs Night Shift AI Hackathon (Sonar × Future AGI)  
**Submission Deadline:** 2026-12-23, 23:59 IST  
**Mode:** Solo build  
**Target Repository:** User fork of `andialbrecht/sqlparse` (BSD-3-Clause; never PR upstream)

---

## 1. Problem Statement

Developers accumulate real static-analysis debt (bugs, security hotspots, cognitive complexity, code smells, low coverage) that never gets cleared during feature sprints. Existing coding agents can draft isolated patches interactively, yet they fail at overnight unattended operation when they:

1. Ignore static-analysis gate failures or introduce new issues.
2. Lose state or duplicate PRs after a crash or forced kill.
3. Hide failures instead of giving an honest morning handover.

## 2. Product Goal

NightShift Gatekeeper is an autonomous overnight crew built on **Omega** (orchestration, durability, crash recovery), **Tirion** (headless code edits), and **SonarQube Cloud** (quality/security gate feedback). Given a forked Python repository, it continuously triages open SonarQube issues, creates isolated fix branches, verifies fixes through `pytest` and SonarQube rescans in a closed loop, opens draft PRs only for verified fixes, recovers cleanly from mid-run kills, and writes an honest morning report.

## 3. Target Users

- **Primary:** Solo developers and maintainers waking up to reviewed, gate-verified draft PRs.
- **Evaluators:** Hackathon judges from Sonar, Future AGI, and WeMakeDevs testing closed-loop tool use, 6-hour autonomy, pull-the-plug recovery, and Morning Report clarity.

## 4. Functional Requirements

| ID | Requirement | Priority |
|---|---|---|
| FR-1 | **Baseline Triage:** The system MUST fetch open SonarQube issues and security hotspots via API, filter excluded paths/rules, rank by severity and file locality, and persist the queue. | MUST |
| FR-2 | **Durable Checkpointing:** Every task state transition (`pending` → `in_progress` → `verifying` → `pr_opened` / `needs_human` / `skipped`) MUST be committed atomically to SQLite before and after external tool calls. | MUST |
| FR-3 | **Pull-the-Plug Recovery:** On restart after `SIGKILL`/process termination, the system MUST reconcile git state, resume or safely reset interrupted work without duplicate branches or PRs, and log the recovery event. | MUST |
| FR-4 | **Headless Fixing via Tirion:** For each queued issue, the system MUST isolate work on a dedicated branch, invoke `tirion --prompt` headlessly with scoped issue context and non-interactive permission handling, and enforce diff-size and path allowlists. | MUST |
| FR-5 | **Closed-Loop Gate Verification:** After running `pytest` + coverage, the system MUST trigger a SonarQube scan, read updated quality gate and issue results via API, and feed exact failures back to Tirion up to a configured retry cap (default `3`). | MUST |
| FR-6 | **Safe Outcome Handling:** Passing fixes MUST open a draft PR on the **user's fork only**. Fixes that exhaust retries, breach guardrails, or fail tests MUST revert cleanly and be marked `needs_human` with raw reasons. | MUST |
| FR-7 | **Append-Only Run Log:** Every agent step, external command summary, gate result, retry, and recovery MUST append a timestamped, secret-scrubbed JSONL entry to `logs/run.jsonl` covering ≥6 continuous hours. | MUST |
| FR-8 | **Morning Report:** At shift end (or on demand), the system MUST generate `MORNING_REPORT.md` (and optional static HTML view) containing shipped draft PRs, SonarQube before → after delta, blocked/refused items and why, crash recoveries, and runtime/budget stats. | MUST |
| FR-9 | **Pacing & Budget Caps:** The system MUST support configurable max runtime, per-item timeout, sleep pacing between tasks, and max task attempts in `config.yaml`. | SHOULD |

## 5. Non-Functional Requirements

- **Safety:** Zero upstream PRs; zero committed secrets/tokens; strict path/diff guardrails.
- **Transparency:** Distinguish verified passes, retries, reverts, and unverified/skipped items honestly in both logs and report.
- **Reproducibility:** Pin tool versions, target base commit SHA, SonarQube project key, and configuration snapshot per shift run.
- **Cross-Platform Reality:** Runs cleanly on Windows 11 with PowerShell, Python 3.14 (`.venv`), Node.js v24, `gh`, and Docker/SonarQube Cloud.

## 6. Out of Scope (v1)

- Auto-merging PRs into `master`/`main`.
- Modifying upstream `andialbrecht/sqlparse`.
- Multi-repository parallel sharding.
- Web dashboard backend / auth system beyond generated static HTML report.

## 7. Success Criteria & Hackathon Gates

1. **Gate 1 (Baseline):** SonarQube Cloud scan of forked `sqlparse` produces ≥25–30 actionable issues (if fewer, document fallback repo decision in `DECISIONS.md`).
2. **Gate 2 (Closed Loop):** At least 1 real issue completes Triage → Tirion → `pytest` → SonarQube → Draft PR end-to-end, and 1 forced/real failure demonstrates retry + feedback or revert to `needs_human`.
3. **Gate 3 (Pull-the-Plug):** Hard-killing mid-item and restarting resumes cleanly with zero duplicate PRs and intact `logs/run.jsonl`.
4. **Gate 4 (6-Hour Run):** ≥6 continuous hours of autonomous execution logged, secret-scrubbed, committed, and summarized in `MORNING_REPORT.md`.
5. **Submission Package:** Public GitHub repo with OSS license, clean `README.md`, SonarQube Cloud project link, 6h run log, Morning Report, demo video, and feedback form submitted before 2026-12-23 23:59 IST.
