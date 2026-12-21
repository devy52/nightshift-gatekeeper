> **Docs:** [README](../README.md) · [PRD](PRD.md) · [TRD](TRD.md) · [DESIGN](DESIGN.md) · [ARCHITECTURE](ARCHITECTURE.md) · [FLOWS](FLOWS.md) · [CODEBASE_MAP](CODEBASE_MAP.md) · **DECISIONS** · [TASKS](TASKS.md) · [GUARDRAILS](GUARDRAILS.md) · [TESTS-INSTRUCTIONS](TESTS-INSTRUCTIONS.md)

# Architectural Decisions Log (DECISIONS.md)

---

## D-001: Target Repository Selection (`andialbrecht/sqlparse` fork)
- **Date:** 2026-12-20
- **Status:** `accepted`
- **Context:** Solo 3-day sprint requiring a 6-hour autonomous run with real SonarQube issues, fast offline tests, atomic per-file PRs, and zero maintainer spam.
- **Options considered:**
  1. `andialbrecht/sqlparse` (fork) — pure Python, zero runtime deps, modular, offline `pytest`.
  2. `psf/requests` (fork) — recognizable, but tests touch `httpbin` (network flake risk).
  3. `pallets/click` (fork) — clean, but Windows terminal/locale test quirks and fewer legacy smells.
  4. `bottlepy/bottle` (fork) — single-file architecture causes merge conflicts across atomic branches.
  5. Official Sonar demo repos — synthetic, run dry in minutes instead of 6 hours.
- **Trade-off matrix:**

| Option | Offline Test Reliability | Multi-File Isolation | Real Issue Richness | Setup Speed |
|---|---|---|---|---|
| `sqlparse` fork | High | High | Medium-High (to verify) | High |
| `requests` fork | Low-Medium | High | Medium-High | Medium |
| `click` fork | Medium | High | Medium | Medium |
| `bottle` fork | High | Low | Medium | High |
| Sonar demo repo | High | Low | Low | High |

- **Decision & rationale:** Fork `andialbrecht/sqlparse` for its zero-dependency offline `pytest` suite and modular file layout.
- **Consequences:** All PRs must strictly target `devy52/sqlparse`. If baseline SonarQube scan yields fewer than ~25–30 actionable issues, supersede with a messier pure-Python fork or personal repo.
- **Supersedes / Superseded-by:** None.

---

## D-002: Hybrid Runtime Architecture (Omega TS Orchestrator + Python Core Workers)
- **Date:** 2026-12-20
- **Status:** `proposed` (confirm after installing & inspecting local `@future-agi/omega` CLI/SDK)
- **Context:** Hackathon requires Omega (`future-agi/omega`, TypeScript/Node.js runtime) + Tirion (CLI coding agent) + SonarQube. Project defaults prefer Python for workers, tests, and tooling; host has both Node `v24.20.0` and Python `3.14.7`.
- **Options considered:**
  1. Pure TypeScript inside Omega only.
  2. Pure Python scripts with no real Omega runtime (fails hackathon judging rubric).
  3. Hybrid: Omega (`@future-agi/omega`) orchestrates the shift crew & lifecycle; Python `.venv` workers handle SQLite WAL state, SonarQube API, Tirion wrapper, guardrails, git/PR ops, and Morning Report (bridged via `omega-client` and/or Omega tool calls).
- **Trade-off matrix:**

| Option | Hackathon Rubric Score | Build Speed (Solo) | Crash Recovery | Maintainability |
|---|---|---|---|---|
| Pure TS Omega | High | Medium (less aligned w/ defaults) | High | Medium |
| Pure Python (no Omega) | Disqualified / Low | High | High | High |
| Hybrid Omega + Python | High | High | High | High |

- **Decision & rationale:** Use Hybrid architecture so Omega genuinely orchestrates the multi-agent crew while Python handles deterministic state, guardrails, testing, and reporting cleanly.
- **Consequences:** Requires running both Node/Omega and Python `.venv`. Exact IPC boundary (`omega serve` + `omega-client` vs Omega invoking Python CLI subcommands) will be finalized immediately after verifying local `omega` installation.
- **Supersedes / Superseded-by:** None.

---

## D-003: SQLite WAL Checkpointing + Clean-Base Reset on Recovery
- **Date:** 2026-12-20
- **Status:** `accepted`
- **Context:** Finalists undergo a "pull-the-plug" test where the process is killed abruptly and expected to resume without duplicating PRs or corrupting repo state.
- **Options considered:**
  1. In-memory queue — loses everything on kill.
  2. Plain JSON file overwritten directly — risks partial/corrupt write on kill.
  3. SQLite WAL mode + pre-effect state commits + `gh pr list` duplicate check + reset interrupted branch to `base_commit`.
- **Trade-off matrix:**

| Option | Crash Safety | Duplicate-PR Prevention | Complexity | External Deps |
|---|---|---|---|---|
| In-memory | None | None | Low | None |
| Raw JSON overwrite | Low | Manual | Low | None |
| SQLite WAL + reset | High | High | Low-Medium | None (stdlib) |

- **Decision & rationale:** Use stdlib `sqlite3` with WAL mode and `gh` reconciliation before re-queuing interrupted work.
- **Consequences:** Slightly more startup recovery code; an interrupted attempt resets cleanly and restarts from `base_commit` rather than patching potentially corrupted partial edits.
- **Supersedes / Superseded-by:** None.

---

## D-004: SonarQube Cloud Hosting + Branch Verification Strategy
- **Date:** 2026-12-20
- **Status:** `proposed` (verify free-tier branch analysis limitation during Step 1)
- **Context:** Submission requires a judge-accessible SonarQube project link, while the overnight loop needs to rescan candidate fix branches before opening draft PRs.
- **Options considered:**
  1. Local Docker SonarQube only — easy branch rescanning, but judges cannot open a live public URL.
  2. SonarQube Cloud only — public URL, but free tier may limit non-default branch analysis.
  3. SonarQube Cloud for public project link + baseline/final snapshots, paired with local Docker SonarQube Community Edition if Cloud free tier blocks candidate-branch scans.
- **Trade-off matrix:**

| Option | Judge Accessibility | Candidate Branch Rescan | Setup Overhead |
|---|---|---|---|
| Local Docker only | Low | High | Low |
| Cloud only | High | Unverified on free tier | Low |
| Cloud + local fallback | High | High | Medium |

- **Decision & rationale:** Prefer SonarQube Cloud directly if it supports our PR/branch scan workflow; add local Docker SonarQube Community only if free-tier limits block automated per-branch verification.
- **Consequences:** Must verify SonarQube Cloud tier capabilities in Step 1 before finalizing `sonar_client.py`.
- **Supersedes / Superseded-by:** None.
