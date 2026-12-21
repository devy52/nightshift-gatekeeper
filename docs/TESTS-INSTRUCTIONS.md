> **Docs:** [README](../README.md) · [PRD](PRD.md) · [TRD](TRD.md) · [DESIGN](DESIGN.md) · [ARCHITECTURE](ARCHITECTURE.md) · [FLOWS](FLOWS.md) · [CODEBASE_MAP](CODEBASE_MAP.md) · [DECISIONS](DECISIONS.md) · [TASKS](TASKS.md) · [GUARDRAILS](GUARDRAILS.md) · **TESTS-INSTRUCTIONS**

# Testing & Verification Instructions (TESTS-INSTRUCTIONS.md)

---

## 1. Environment Rule

Always run Python tests using the project virtual environment:
```powershell
.\.venv\Scripts\python.exe -m pytest
```
Never claim a feature passes without executing the command and observing the output.

## 2. Test Layers

1. **Unit Tests (focused per feature):**
   - `tests/test_config.py` — config parsing, missing env var failure, default bounds.
   - `tests/test_logger.py` — JSONL validity, flush behavior, secret scrubber redaction across token formats.
   - `tests/test_state.py` — SQLite WAL creation, idempotent triage upsert, state transitions, retry counters.
   - `tests/test_guardrails.py` — fork-owner mismatch rejection, denied paths, max files/lines cap, identical diff loop detector.
   - `tests/test_git_ops.py` — mocked/temp-repo branch isolation, clean revert on failure, duplicate PR detection.
   - `tests/test_report.py` — deterministic delta computation, honest refusal/recovery sections, HTML escaping.
2. **Pull-the-Plug Recovery Test (Automated):**
   - Spawn worker subprocess against a temp repo + SQLite DB, kill forcefully mid-task (`proc.kill()`), restart recovery, assert:
     - Working tree is clean at `base_commit`.
     - Existing PR is reconciled to `pr_opened` (not duplicated).
     - Unfinished task without PR is requeued with `attempts` preserved.
     - `recovery_count` incremented and logged in `run.jsonl`.
3. **Live Integration Gate Tests:**
   - **Gate 1 (Baseline):** Run `pytest` and SonarQube scan on `d:\PROJS\sqlparse-nightshift`; record baseline counts (`bugs`, `vulnerabilities`, `security_hotspots`, `code_smells`, `coverage`).
   - **Gate 2 (Closed Loop):** Execute 1 real issue end-to-end (verify draft PR appears on `devy52/sqlparse`) and 1 forced-failure case (verify diagnostic feedback sent to Tirion and clean revert to `needs_human` on retry exhaustion).
   - **Gate 3 (Soak + Live Kill):** Run unattended 30–60 min, kill live process mid-branch, restart, confirm clean resume and no duplicate PRs.
   - **Gate 4 (6-Hour Overnight Run):** Run continuously ≥6 hours; verify `logs/run.jsonl` spans ≥6 hours with valid JSON lines, zero leaked secrets, and matching `MORNING_REPORT.md` totals.

## 3. Target Repo Validation Command (`sqlparse`)

Run inside `d:\PROJS\sqlparse-nightshift`:
```powershell
uv run pytest --cov=sqlparse --cov-report=xml:coverage.xml
```
*(Confirm exact command after cloning `devy52/sqlparse` and reading its `pyproject.toml`.)*

## 4. Pre-Submission Checks
- `.\.venv\Scripts\python.exe -m pytest` passes.
- `logs/run.jsonl` parsed end-to-end with zero malformed lines and timestamp span ≥ 6 hours.
- Secret scan reports 0 hits in repo, `logs/`, and `reports/`.
- `git status` clean, OSS `LICENSE` present, `README.md` complete.
