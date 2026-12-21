> **Docs:** [README](../README.md) · [PRD](PRD.md) · [TRD](TRD.md) · [DESIGN](DESIGN.md) · [ARCHITECTURE](ARCHITECTURE.md) · [FLOWS](FLOWS.md) · [CODEBASE_MAP](CODEBASE_MAP.md) · [DECISIONS](DECISIONS.md) · [TASKS](TASKS.md) · **GUARDRAILS** · [TESTS-INSTRUCTIONS](TESTS-INSTRUCTIONS.md)

# Guardrails & Safety Fence (GUARDRAILS.md)

---

## 1. Non-Negotiable Hard Boundaries

1. **Fork-Only Git Operations:** Every `git push` and `gh pr create --draft` MUST assert that the target repository owner matches `target.allowed_owner` in `config.yaml` (`devy52`). Any mismatch aborts immediately. Pushing or opening PRs against `andialbrecht/sqlparse` is strictly forbidden.
2. **Draft PRs Only — Never Auto-Merge:** The crew MAY open draft PRs on the fork. It MUST NEVER merge PRs, push directly to `master`, or force-push.
3. **Zero Secret Leakage:**
   - `.env`, tokens, API keys, and `keys.txt` MUST NEVER be read into prompts, committed, logged, or rendered into reports.
   - `logger.py` MUST scrub common secret patterns (`gho_`, `ghp_`, `sk-`, `sqp_`, `squ_`, `Bearer `, `api_key=`, exact values of configured env vars) before writing `logs/run.jsonl` or `MORNING_REPORT.md`.
4. **Non-Interactive Execution:** Tirion MUST run with `--prompt-permission-mode fail-on-ask` (verified locally after install) and a hard per-attempt timeout so an unattended run never hangs waiting for stdin approval.

## 2. Diff & File Guardrails (Per Task)

| Guardrail | Default Limit | Action on Breach |
|---|---|---|
| Allowed paths | `sqlparse/**`, `tests/**` | Revert branch, mark `needs_human` |
| Denied paths | `.github/**`, `LICENSE*`, `pyproject.toml`, `uv.lock`, `*.yml`, `*.yaml` | Revert branch, mark `needs_human` |
| Max files changed per PR | `4` | Revert branch, mark `needs_human` |
| Max lines added + deleted | `250` | Revert branch, mark `needs_human` |
| Max retries per issue | `3` | Revert branch, mark `needs_human` |
| Identical failing diff repeat | `2` consecutive identical hashes | Early abort to `needs_human` |
| Shift wall-clock limit | Configurable (e.g., `25200s` = 7h) | Stop claiming new tasks, finalize report |

## 3. Refusal Rules (Honest Skips)

The Triage/Fixer pipeline MUST refuse and record why (for the Morning Report) rather than guessing when:
- A task touches authentication, cryptography, packaging/build scripts, or external dependencies.
- `tirion` exits non-zero or times out after retries.
- Fixing a SonarQube issue introduces **any** new `BLOCKER` or `CRITICAL` issue or breaks `pytest`.
- Existing code around the issue has no clear test coverage and the fix would change public API behavior.

## 4. Secret Verification Before Submission

Before pushing NightShift Gatekeeper or submitting `logs/run.jsonl`:
- Run regex/pattern secret scan across repo files, `logs/`, and `reports/`.
- Confirm `.env` and `state/*.db` are excluded via `.gitignore`.
- Confirm no raw tokens appear in git commit history.
