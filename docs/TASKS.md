> **Docs:** [README](../README.md) · [PRD](PRD.md) · [TRD](TRD.md) · [DESIGN](DESIGN.md) · [ARCHITECTURE](ARCHITECTURE.md) · [FLOWS](FLOWS.md) · [CODEBASE_MAP](CODEBASE_MAP.md) · [DECISIONS](DECISIONS.md) · **TASKS** · [GUARDRAILS](GUARDRAILS.md) · [TESTS-INSTRUCTIONS](TESTS-INSTRUCTIONS.md)

# Tasks & Multi-Agent Handoff (TASKS.md)

## Current state / Next step
- **Current state (2026-12-21):** Consolidated `docs/` at repository root (`D:\PROJS\WeMakeDevsxNightShift`). Installed **Omega CLI `1.9.0`** (`D:\Programs\npm-global\omega.cmd`) and **Tirion CLI `0.5.0.983`** (`D:\Programs\tirion\tirion.exe`, `-NoApp`) on D drive. Forked and cloned `devy52/sqlparse` to `D:\PROJS\sqlparse-nightshift`. Scaffolded Node.js project with `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory` (`^1.9.0`), crash-safe `src/index.mjs`, `src/index.test.mjs` (**3 pass, 0 fail**), `LICENSE` (MIT), `.env.example`, and `.env` (gitignored). Public repo created at `https://github.com/devy52/nightshift-gatekeeper`. SonarCloud API token verified (`ok:true`, 0 issues because `devy52_sqlparse` is not scanned yet).
- **Next step:** Import `devy52/nightshift-gatekeeper` (Rule 05 quality gate) and `devy52/sqlparse` into SonarCloud and run initial scan (**Gate 1**), then wire live per-issue branch + `pytest` + SonarQube rescan + draft PR loop and run the 6-hour autonomous shift.

---

## Incremental Task Board (Deadline: 2026-12-23, 23:59 IST)

### Phase 0 — Baseline & Tool Verification
- [x] Verify hackathon rules, judging rubric, and submission requirements (WeMakeDevs Night Shift)
- [x] Audit local tools & host versions
- [x] Verify `andialbrecht/sqlparse` metadata (`BSD-3-Clause`, `master`, pure Python)
- [x] Write canonical docs baseline (`docs/` + `README.md`)
- [x] Install and verify `tirion` CLI on D drive (`D:\Programs\tirion\tirion.exe`, `0.5.0.983`)
- [x] Install and verify `@future-agi/omega` CLI on D drive (`D:\Programs\npm-global\omega.cmd`, `1.9.0`)
- [x] Fork `andialbrecht/sqlparse` → `devy52/sqlparse` and clone to `D:\PROJS\sqlparse-nightshift`
- [x] Create public GitHub repo `devy52/nightshift-gatekeeper` with MIT `LICENSE`, `README.md`, `.env.example`
- [ ] Run baseline `pytest` and SonarQube Cloud scan (**Gate 1:** ≥25–30 actionable issues; check free-tier branch analysis)
- [ ] Finalize `D-002` (Omega↔Python IPC) and `D-004` (SonarQube branch rescan method)

### Phase 1 — Project Scaffold & Core State
- [ ] Create repo config baseline (`pyproject.toml`, `pyrefly.toml`, `pyrightconfig.json`, `config.yaml`, `.env.example`, `.gitignore`, `LICENSE`)
- [ ] Feature 1: `config.py` + `logger.py` (JSONL + secret scrubber) + unit tests
- [ ] Feature 2: `state.py` (SQLite WAL store + idempotent triage upsert + crash recovery) + `SIGKILL` recovery unit tests

### Phase 2 — Safety, SonarQube, Tirion, Git Closed Loop
- [ ] Feature 3: `guardrails.py` (fork owner assertion, path allowlist/denylist, diff caps, secret check) + unit tests
- [ ] Feature 4: `sonar_client.py` (API queries, baseline/post-fix snapshots, scanner trigger) + live verification
- [ ] Feature 5: `git_ops.py` (isolated branch, clean reset, fork-only draft PR, duplicate PR lookup) + tests
- [ ] Feature 6: `tirion_runner.py` (headless prompt builder, timeout, `fail-on-ask`, retry diagnostic injection)
- [ ] Feature 7: Omega crew (`omega/`) wiring Triage → Fixer → Gate Verifier → Morning Reporter (**Gate 2:** 1 end-to-end pass + 1 retry/revert)

### Phase 3 — Reporting, Soak Test & 6-Hour Run
- [ ] Feature 8: `report.py` (`MORNING_REPORT.md` + `morning_report.html`)
- [ ] 30–60 min unattended soak test + live pull-the-plug drill (**Gate 3**)
- [ ] **6-hour+ overnight autonomous run** (Dec 22 night → Dec 23 morning) (**Gate 4**)

### Phase 4 — Packaging & Submission
- [ ] Scrub secrets from `logs/run.jsonl`, `reports/`, repo history
- [ ] Finalize `README.md`, record demo video, verify SonarQube Cloud public link
- [ ] Submit hackathon form + feedback form (optional: star Omega repo + social post)
