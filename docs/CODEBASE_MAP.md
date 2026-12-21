> **Docs:** [README](../README.md) · [PRD](PRD.md) · [TRD](TRD.md) · [DESIGN](DESIGN.md) · [ARCHITECTURE](ARCHITECTURE.md) · [FLOWS](FLOWS.md) · **CODEBASE_MAP** · [DECISIONS](DECISIONS.md) · [TASKS](TASKS.md) · [GUARDRAILS](GUARDRAILS.md) · [TESTS-INSTRUCTIONS](TESTS-INSTRUCTIONS.md)

# Codebase Map — NightShift Gatekeeper

> **Status:** Documentation baseline only. Source directories below are planned and NOT created yet. Update this map immediately whenever files are created, renamed, moved, or deleted.

---

## Current Repository Layout

```text
nightshift-gatekeeper/
├── README.md                  # Root overview, setup, status, links
└── docs/
    ├── PRD.md                 # Product requirements & hackathon gates
    ├── TRD.md                 # Verified tooling, integrations, technical constraints
    ├── DESIGN.md              # State machine, SQLite schema, crash recovery, report format
    ├── ARCHITECTURE.md        # Component boundaries & Mermaid architecture diagram
    ├── FLOWS.md               # Shift loop, pull-the-plug recovery, retry flows
    ├── CODEBASE_MAP.md        # This file
    ├── DECISIONS.md           # Architectural Decision Records (ADRs)
    ├── TASKS.md               # Active handoff state & incremental task checklist
    ├── GUARDRAILS.md          # Hard safety boundaries, secret rules, refusal rules
    └── TESTS-INSTRUCTIONS.md  # Verification gates, unit/recovery tests, soak drill
```

## Planned Layout (after docs gate sign-off & tool verification)

```text
nightshift-gatekeeper/
├── config.yaml                # Non-secret runtime config
├── pyproject.toml             # Python 3.14 deps, pytest, lint config
├── pyrefly.toml               # Pyrefly type-checking config
├── pyrightconfig.json         # Pyright config pointing to .venv
├── .env.example               # Env var placeholders (real .env gitignored)
├── .gitignore                 # Excludes .env, .venv, state/*.db, raw secrets
├── LICENSE                    # MIT open-source license
├── omega/                     # Omega crew definition & orchestration config (TS/Node)
├── src/nightshift/
│   ├── __init__.py
│   ├── config.py              # Typed config loader (config.yaml + env vars)
│   ├── logger.py              # Append-only JSONL logger + secret scrubber
│   ├── state.py               # SQLite WAL store + crash recovery logic
│   ├── guardrails.py          # Fork verification, diff/path limits, refusal rules
│   ├── sonar_client.py        # SonarQube API client & scanner runner
│   ├── tirion_runner.py       # Headless Tirion CLI wrapper with timeouts
│   ├── git_ops.py             # Branching, reverting, fork-only draft PR creation
│   ├── report.py              # MORNING_REPORT.md + morning_report.html generator
│   └── cli.py                 # Entrypoint: triage, run, recover, report
├── tests/                     # Unit tests + pull-the-plug recovery tests
├── logs/                      # Scrubbed run.jsonl (committed 6h submission artifact)
└── reports/                   # Generated MORNING_REPORT.md + morning_report.html
```

## External Target Working Tree (Separate Folder)

- `d:\PROJS\sqlparse-nightshift\` — Clone of user fork `devy52/sqlparse` (not part of this repo).
