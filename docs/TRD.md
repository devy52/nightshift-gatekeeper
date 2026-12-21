> **Docs:** [README](../README.md) · [PRD](PRD.md) · **TRD** · [DESIGN](DESIGN.md) · [ARCHITECTURE](ARCHITECTURE.md) · [FLOWS](FLOWS.md) · [CODEBASE_MAP](CODEBASE_MAP.md) · [DECISIONS](DECISIONS.md) · [TASKS](TASKS.md) · [GUARDRAILS](GUARDRAILS.md) · [TESTS-INSTRUCTIONS](TESTS-INSTRUCTIONS.md)

# Technical Requirements Document (TRD) — NightShift Gatekeeper

---

## 1. Verified Host Environment (2026-12-20)

| Component | Status | Version / Details |
|---|---|---|
| OS / Shell | Verified | Windows, PowerShell (`pwsh`) |
| Python | Verified | `3.14.7` (project MUST use `.venv` via `uv`) |
| `uv` | Verified | `0.12.5` |
| Node.js | Verified | `v24.20.0` (satisfies `@future-agi/omega` `>= 22.18.0`) |
| Docker | Verified | `29.8.0` |
| Git / GitHub CLI | Verified | `git 2.50.1.windows.1`, `gh 2.106.1` (authenticated as `devy52`) |
| `sonar-scanner` | Missing locally | Use `pysonar` / Docker `sonarsource/sonar-scanner-cli` or SonarQube Cloud CI |
| `omega` CLI | Not yet installed | Install `@future-agi/omega` (npm) + `omega-client` (Python) in setup step |
| `tirion` CLI | Not yet installed | Install via official PowerShell script from `tirioncode/tirion` in setup step |

> **Note:** Exact installed flags for `omega` and `tirion` MUST be re-verified locally via `--help` right after installation before writing wrapper code.

## 2. Stack & Integrations

### 2.1 Orchestration Layer — Omega (`future-agi/omega`, Apache-2.0)
- **Runtime:** TypeScript / Node.js (`@future-agi/omega`), started via `omega serve` (or `@future-agi/omega-core` workflow definitions).
- **Python Bridge:** `omega-client` talking to the local served Omega HTTP endpoint, OR Omega orchestrator invoking Python worker tools. Final wiring is decided after verifying installed `omega` CLI/SDK docs (see [DECISIONS.md](DECISIONS.md) D-002).
- **Role:** Runs the multi-agent shift crew (`triage`, `fixer_supervisor`, `gate_verifier`, `morning_reporter`), holds shift budget/pacing policy, and handles durable resumption across restarts.

### 2.2 Coding Agent — Tirion (`tirioncode/tirion`)
- **Invocation Mode:** Headless non-interactive CLI (`tirion --prompt ...` / `-p`).
- **Expected Flags (from official docs; verify locally after install):**
  - `-p`, `--prompt <msg>` — headless single or queued prompts
  - `--cd <path>` — run against the forked `sqlparse` working tree
  - `--timeout <secs>` — hard execution limit per attempt
  - `--prompt-permission-mode fail-on-ask` — prevent hanging on interactive approvals
  - `-o <file>` — capture final agent response cleanly
  - Optional: `--access <level>`, `--mode <mode>`
- **SonarQube Context:** Connect Tirion to the **SonarQube MCP Server** where supported so Tirion can query rule details and remediation hints during edits.

### 2.3 Static Analysis & Quality Gate — SonarQube Cloud
- **Hosting:** SonarQube Cloud (free for public GitHub repos, directly provides a public judge-accessible project URL).
- **Scanner Strategy:** Run `pysonar` / Docker `sonarsource/sonar-scanner-cli` against the candidate branch (using a dedicated branch analysis key or PR/branch parameter supported by SonarQube Cloud tier — **verify whether branch analysis is enabled on the free tier during Step 1**; fallback: scan locally into a local SonarQube Docker container OR push branch and scan via a temporary analysis project key / GitHub Actions workflow).
- **API Queries:**
  - Read open issues & security hotspots via SonarQube Web API (`/api/issues/search`, `/api/hotspots/search`).
  - Read Quality Gate status (`/api/qualitygates/project_status`) and project measures (`/api/measures/component`).
  - Secret handling: `SONAR_TOKEN` supplied exclusively via environment variable (`.env`, gitignored).

### 2.4 Target Repository — `andialbrecht/sqlparse` (Fork)
- **License:** BSD-3-Clause (verified via `gh api`).
- **Default branch:** `master` (verified).
- **Size:** ~1,766 KB (`sqlparse/`, `tests/`, `pyproject.toml`, `uv.lock`).
- **Open upstream issues:** 243 (note: SonarQube issue count is NOT yet scanned and remains unverified until baseline setup).
- **Remote safety:** Origin points strictly to `devy52/sqlparse` (user fork). Push & `gh pr create --draft` MUST assert `repo_owner == configured_fork_owner` and refuse any mismatch.

### 2.5 Persistence & Logging
- **State Store:** SQLite (`state/nightshift.db`) using WAL mode (`PRAGMA journal_mode=WAL;`) and synchronous commits for crash safety.
- **Run Log:** Append-only UTF-8 JSONL (`logs/run.jsonl`), flushed (`fsync`/line flush) after every event.
- **Report Artifacts:** `reports/MORNING_REPORT.md` and `reports/morning_report.html` (generated deterministically from `state/nightshift.db` + `logs/run.jsonl` + optional shift-lead narrative).

### 2.6 Configuration & Tooling Baseline
- `pyproject.toml` — Python 3.14, dependencies, pytest, ruff/lint settings.
- `pyrefly.toml` — type checker config pointing to `.venv`.
- `pyrightconfig.json` — interpreter/venv path and strictness config.
- `config.yaml` — non-secret runtime settings (fork repo path/slug, SonarQube project key/URL, pacing, timeouts, retry caps, diff limits, allowlist/denylist).
- `.env.example` — placeholder env var names only (`SONAR_TOKEN`, `GITHUB_TOKEN`, LLM provider key, Omega URL). Real `.env` MUST stay gitignored.

## 3. Error Handling & Reliability Requirements

- All subprocess calls (`git`, `pytest`, `tirion`, `gh`, scanner) MUST specify explicit `timeout` and capture `stdout`/`stderr` with secret redaction before logging.
- Bare `except:` is prohibited; transient network/API errors retry with bounded exponential backoff, while guardrail violations fail fast and mark `needs_human`.
- `SIGINT`/`SIGTERM` handlers flush current log/state cleanly; **unhandled `SIGKILL`** is still safe because state transitions are persisted *before* side effects occur.

## 4. Known Technical Risks (to verify in setup)

1. **SonarQube Cloud free tier branch scanning:** Free tier often restricts branch/PR analysis to default branch only. Mitigation: test during Step 1; if restricted, either run a local Docker `sonarqube:community` instance for candidate-branch rescanning alongside SonarQube Cloud for the public `master` baseline/final snapshot, or use SonarQube Cloud PR analysis via GitHub Actions.
2. **LLM rate/cost limits over 6 hours:** Mitigate with pacing delay, per-call timeout, token-conscious prompts, and hard shift budget caps in `config.yaml`.
3. **Tirion Windows sandbox/permission quirks:** Verify `--prompt-permission-mode fail-on-ask` and `--cd` behavior on a disposable branch before enabling overnight runs.
