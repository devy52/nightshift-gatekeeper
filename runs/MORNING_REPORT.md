# NightShift Morning Report

> **Good morning.** While you slept, the night crew triaged SonarCloud issues, dodged rate limits, recovered from crashes, and left you clean, isolated branches to review over coffee — no `main` merges, no silent failures, no fake green checkmarks.

## Shift Scoreboard

| Metric | Value |
|---|---|
| **Generated** | `2026-12-23T09:55:30.842Z` |
| **Run mode** | `live` |
| **Status** | `completed` |
| **Log span** | `31.2h` (218 events across 2 log files) |
| **Issues in queue** | 25 |
| **Patched (ready for review)** | **15** |
| **Needs human (honestly stuck)** | 3 |
| **Pending (next shift)** | 7 |
| **Crash recoveries** | 14 |
| **Rate-limit / quota fallbacks** | 24 |
| **Pacing cooldowns** | 40 |

- **Patched:** 15
- **Needs human:** 3
- **Pending:** 7
- **Crash recoveries:** 14

## Shipped Overnight (Review These First)

| Issue | Rule | Severity | File | Attempts | Branch |
|---|---|---|---|---|---|
| `AaKYyA_yKEsU7_AK_XMd` | `python:S7493` | MAJOR | `scripts/run_evidence_refinement_benchmark.py:207` | 2 | `nightshift/AaKYyA_yKEsU7_AK_XMd` |
| `AaKYyA_yKEsU7_AK_XMe` | `python:S7493` | MAJOR | `scripts/run_evidence_refinement_benchmark.py:211` | 3 | `nightshift/AaKYyA_yKEsU7_AK_XMe` |
| `AaKYyA_yKEsU7_AK_XMh` | `pythonsecurity:S8707` | MAJOR | `scripts/run_evidence_refinement_benchmark.py:211` | 2 | `nightshift/AaKYyA_yKEsU7_AK_XMh` |
| `AaKYyA_yKEsU7_AK_XMf` | `python:S7493` | MAJOR | `scripts/run_evidence_refinement_benchmark.py:279` | 2 | `nightshift/AaKYyA_yKEsU7_AK_XMf` |
| `AaKYyA_VKEsU7_AK_XLR` | `python:S1244` | MAJOR | `scripts/run_hybrid_repeatability_study.py:446` | 2 | `nightshift/AaKYyA_VKEsU7_AK_XLR` |
| `AaKYyA_VKEsU7_AK_XLS` | `python:S1244` | MAJOR | `scripts/run_hybrid_repeatability_study.py:447` | 2 | `nightshift/AaKYyA_VKEsU7_AK_XLS` |
| `AaKYyA_VKEsU7_AK_XLT` | `python:S1244` | MAJOR | `scripts/run_hybrid_repeatability_study.py:448` | 2 | `nightshift/AaKYyA_VKEsU7_AK_XLT` |
| `AaKYyA_VKEsU7_AK_XLV` | `python:S1244` | MAJOR | `scripts/run_hybrid_repeatability_study.py:450` | 2 | `nightshift/AaKYyA_VKEsU7_AK_XLV` |
| `AaKYyA_VKEsU7_AK_XLW` | `python:S1244` | MAJOR | `scripts/run_hybrid_repeatability_study.py:451` | 2 | `nightshift/AaKYyA_VKEsU7_AK_XLW` |
| `AaKYyA_VKEsU7_AK_XLX` | `python:S7493` | MAJOR | `scripts/run_hybrid_repeatability_study.py:504` | 2 | `nightshift/AaKYyA_VKEsU7_AK_XLX` |
| `AaKYyA_VKEsU7_AK_XLY` | `python:S7493` | MAJOR | `scripts/run_hybrid_repeatability_study.py:569` | 2 | `nightshift/AaKYyA_VKEsU7_AK_XLY` |
| `AaKYyA-5KEsU7_AK_XKz` | `python:S8786` | MAJOR | `src/router/coordinator.py:687` | 2 | `nightshift/AaKYyA-5KEsU7_AK_XKz` |
| `AaKYyA_jKEsU7_AK_XL5` | `python:S1244` | MAJOR | `scripts/audit_eval_v2.py:156` | 2 | `nightshift/AaKYyA_jKEsU7_AK_XL5` |
| `AaKYyA_tKEsU7_AK_XMP` | `pythonsecurity:S8705` | MAJOR | `scripts/browser_compare_plain_hybrid.py:114` | 2 | `nightshift/AaKYyA_tKEsU7_AK_XMP` |
| `AaKYyA_TKEsU7_AK_XLP` | `pythonsecurity:S8707` | MAJOR | `scripts/compare_plain_vector_hybrid.py:78` | 2 | `nightshift/AaKYyA_TKEsU7_AK_XLP` |

## What I Refused to Touch / Honest Failures

These hit guardrails, max retries, or quota walls. No sneaky hacks were applied:

- **`AaKYyA_1KEsU7_AK_XMp`** (`text:S8565` in `pyproject.toml`, 3 attempts) — Blocked by safety fence (`fail-on-ask` denied network/tool request).
- **`AaKYyA_yKEsU7_AK_XMc`** (`python:S7493` in `scripts/run_evidence_refinement_benchmark.py`, 3 attempts) — Hit API quota (`RESOURCE_EXHAUSTED`) — refused to spin endlessly.
- **`AaKYyA_yKEsU7_AK_XMg`** (`pythonsecurity:S8707` in `scripts/run_evidence_refinement_benchmark.py`, 3 attempts) — Local `llama.cpp` window reported as 8,192 tokens (below Tirion minimum).

## Overnight Survival Log

**Model runs recorded:**
- `openai_compatible:moonshotai/kimi-k3.1-pro`: 21 attempts
- `google:gemini-3.5-flash-lite`: 18 attempts
- `unknown:default`: 8 attempts
- `llamacpp:Qwen3-4B-Instruct-2507-Q4_K_M`: 3 attempts
- `openai_compatible:minimaxai/minimax-m3.1-flash`: 3 attempts
- `google:gemini-4-helium`: 1 attempt

**Automatic provider fallbacks (kept the crew alive):**
- `google:gemini-4-helium -> openai_compatible:moonshotai/kimi-k3.1-pro`: 21×
- `google:gemini-3.5-flash-lite -> openai_compatible:minimaxai/minimax-m3.1-flash`: 3×

- **Tirion exits:** 15 clean (`exitCode: 0`) · 39 non-zero (retried or parked safely).
- **Audit logs:** `runs/run-2026-12-21.jsonl`, `runs/run-2026-12-22.jsonl`

## Your Coffee-Break Checklist

1. Spot-check diffs on the patched `nightshift/<id>` branches before opening/merging PRs.
2. Triage the `needs_human` items above (mostly lockfile/network policy or rate-limit walls).
3. Re-scan with SonarCloud and verify the quality gate stays green.
4. Next shift picks up the remaining **pending** queue straight from `runs/checkpoint.json`.
