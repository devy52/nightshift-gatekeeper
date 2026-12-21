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

## How It Works
- Modeled on `future-agi/omega` `examples/cookbook/39-crash-safe-workflow` and `41-nightly-scheduled-agent`.
- **Agent 1 (Triage & Verifier):** Pulls open SonarQube issues, persists progress atomically to `runs/checkpoint.json`.
- **Agent 2 (Fixer):** Calls `tirion.exe --prompt` with `--prompt-permission-mode fail-on-ask` and `--timeout` on isolated branches inside your fork.
- **Logs & Report:** Every step writes a secret-scrubbed timestamped JSON line to `runs/run-YYYY-MM-DD.jsonl` and generates `runs/MORNING_REPORT.md`.

## Safety
- Never commit `.env` or API keys.
- Only target your fork (`devy52/sqlparse`); never open automated PRs against upstream.
