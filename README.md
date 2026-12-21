> **Docs:** **README** · [PRD](docs/PRD.md) · [TRD](docs/TRD.md) · [DESIGN](docs/DESIGN.md) · [ARCHITECTURE](docs/ARCHITECTURE.md) · [FLOWS](docs/FLOWS.md) · [CODEBASE_MAP](docs/CODEBASE_MAP.md) · [DECISIONS](docs/DECISIONS.md) · [TASKS](docs/TASKS.md) · [GUARDRAILS](docs/GUARDRAILS.md) · [TESTS-INSTRUCTIONS](docs/TESTS-INSTRUCTIONS.md)

# NightShift Gatekeeper

Crash-safe overnight **Omega + Tirion + SonarQube** agent crew for the **WeMakeDevs Night Shift** hackathon.

## Installed Tool Paths (D Drive)
- **Omega CLI:** `D:\Programs\npm-global\omega.cmd` (`1.9.0`)
- **Tirion CLI:** `D:\Programs\tirion\tirion.exe` (`0.5.0.983`, headless)
- **Target Repo Fork:** `D:\PROJS\sqlparse-nightshift` (`devy52/sqlparse`)
- **npm Cache:** `D:\Caches\npm`

## Setup

1. **Install dependencies** (uses `@future-agi/*` scope only — never `@omega/*`):
   ```powershell
   npm install
   ```

2. **Configure environment:**
   Copy `.env.example` to `.env` (already gitignored) and fill in your LLM API keys and `SONAR_TOKEN`.

3. **Verify tests (keyless, crash-recovery check):**
   ```powershell
   npm test
   ```

4. **Run dry-run shift:**
   ```powershell
   node src/index.mjs --dry-run
   ```

5. **Run live shift (requires SonarQube project + LLM auth):**
   ```powershell
   npm start
   ```

## What the Agents Do
1. **Triage & Gate Verifier Agent (`triage_sonar` — Omega):** Queries open SonarQube issues and security hotspots on `devy52/sqlparse`, prioritizes them, persists the queue atomically in `runs/checkpoint.json`, and verifies fixes against `pytest` and SonarQube rescans.
2. **Fixer Agent (`run_tirion_fix` — Tirion):** Checks out an isolated branch (`nightshift/<issue-id>`) in `D:\PROJS\sqlparse-nightshift`, invokes `tirion.exe --prompt` with `--prompt-permission-mode fail-on-ask` and `--timeout` to apply a minimal fix + test, and never pushes to upstream or `master`.
3. **Shift Lead (Morning Report):** Writes a secret-scrubbed timestamped JSONL log to `runs/run-YYYY-MM-DD.jsonl` on every step and generates an honest `runs/MORNING_REPORT.md` (triaged, patched, blocked, and recovered counts).

## AI Tools Used (Besides Tirion)
- **Future AGI Omega** (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`, CLI `1.9.0`) — durable workflow orchestration and crash recovery.
- **Fireworks AI** (`accounts/fireworks/models/deepseek-v4p1-flash`) — configured LLM provider for agent reasoning (with Gemini / NVIDIA / OpenRouter available in `.env.example`).
- **Google Antigravity (Gemini)** — coding assistant used during development to scaffold and verify the repository.

## Logs & Artifacts
- Timestamped step logs: `runs/run-YYYY-MM-DD.jsonl` (secret-scrubbed before write)
- Atomic checkpoint state: `runs/checkpoint.json`
- Overnight summary: `runs/MORNING_REPORT.md`

## How It Works
- Modeled on `future-agi/omega` `examples/cookbook/39-crash-safe-workflow` and `41-nightly-scheduled-agent`.
- Restarting `node src/index.mjs` resumes from `runs/checkpoint.json` without duplicating completed steps.

## Safety
- Never commit `.env` or API keys.
- Only target your fork (`devy52/sqlparse`); never open automated PRs against upstream.
