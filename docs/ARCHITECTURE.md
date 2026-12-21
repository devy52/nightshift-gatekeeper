> **Docs:** [README](../README.md) · [PRD](PRD.md) · [TRD](TRD.md) · [DESIGN](DESIGN.md) · **ARCHITECTURE** · [FLOWS](FLOWS.md) · [CODEBASE_MAP](CODEBASE_MAP.md) · [DECISIONS](DECISIONS.md) · [TASKS](TASKS.md) · [GUARDRAILS](GUARDRAILS.md) · [TESTS-INSTRUCTIONS](TESTS-INSTRUCTIONS.md)

# Architecture — NightShift Gatekeeper

---

## 1. High-Level Component Architecture

```mermaid
flowchart TB
    subgraph Config["Configuration & Secrets"]
        YAML["config.yaml"]
        ENV[".env (gitignored)"]
    end

    subgraph OmegaLayer["Omega Orchestration Crew (Node.js / omega serve)"]
        CREW["Shift Crew Orchestrator"]
        A_TRI["Triage Role"]
        A_FIX["Fixer Supervisor Role"]
        A_VER["Gate Verifier Role"]
        A_REP["Morning Lead Role"]
    end

    subgraph PyCore["Python Core Workers (.venv)"]
        CLI["nightshift/cli.py"]
        STORE["nightshift/state.py (SQLite WAL)"]
        LOG["nightshift/logger.py (JSONL + scrubber)"]
        SONAR["nightshift/sonar_client.py"]
        TIR["nightshift/tirion_runner.py"]
        GIT["nightshift/git_ops.py"]
        GRD["nightshift/guardrails.py"]
        REP["nightshift/report.py"]
    end

    subgraph External["External Systems"]
        SQC["SonarQube Cloud / Local Server"]
        MCP["SonarQube MCP Server"]
        TIRCLI["tirion CLI (headless)"]
        FORK["Target Repo Fork (devy52/sqlparse)"]
        GH["GitHub API (gh CLI)"]
    end

    YAML --> CLI
    ENV --> CLI
    CLI --> CREW
    CREW --> A_TRI & A_FIX & A_VER & A_REP
    A_TRI --> SONAR
    A_FIX --> TIR & GRD & GIT
    A_VER --> SONAR & GIT & GH
    A_REP --> REP
    SONAR --> SQC
    TIR --> TIRCLI
    TIRCLI -.-> MCP
    GIT --> FORK
    GH --> FORK
    PyCore --> STORE
    PyCore --> LOG
```

## 2. Responsibility Boundaries

| Component | Owns | Must NOT Own |
|---|---|---|
| **Omega Crew (`omega/`)** | Long-running shift lifecycle, role delegation, pacing, resumable workflow steps | Direct unvalidated `git push` or raw secret handling |
| **`state.py`** | Atomic SQLite WAL persistence, task claims, crash recovery reconciliation | Calling LLMs or network scanners |
| **`sonar_client.py`** | Fetching baseline/post-fix measures, issues, hotspots, quality gates; invoking scanner | Modifying target repo files |
| **`tirion_runner.py`** | Building scoped prompts, invoking `tirion --prompt` headlessly with timeout & `fail-on-ask`, capturing outputs | Opening PRs or bypassing guardrails |
| **`guardrails.py`** | Fork-owner check, path allowlist/denylist, max diff lines/files, forbidden file checks, secret scrubbing | Network I/O or silent overrides |
| **`git_ops.py`** | Clean branch creation, staging, committing, reverting, `gh pr create --draft`, duplicate PR lookup | Pushing to non-fork remotes or merging PRs |
| **`logger.py`** | Append-only, flushed, secret-scrubbed `logs/run.jsonl` | Storing raw tokens or unredacted env dumps |
| **`report.py`** | Deterministic `MORNING_REPORT.md` + `morning_report.html` generation from persisted facts | Inventing metrics not recorded in `state.db` / `run.jsonl` |

## 3. Repository Separation

- **`d:\PROJS\nightshift-gatekeeper`** — Public hackathon submission repo containing Omega crew config, Python core workers, tests, docs, scrubbed `logs/run.jsonl`, and `reports/`.
- **`d:\PROJS\sqlparse-nightshift`** — Separate local clone of the user's fork `devy52/sqlparse` (referenced via `config.yaml`). Keeping it separate avoids polluting NightShift's git history or SonarQube metrics with `sqlparse` code.

## 4. Failure Isolation

- **Per-item blast radius:** Each issue runs on its own branch off `base_commit`. A failed edit, test hang, or SonarQube timeout reverts only that branch and marks only that task `needs_human`; the shift continues to the next queued issue.
- **Process crash blast radius:** WAL-mode SQLite + pre-effect checkpoints + `gh` duplicate PR reconciliation allow safe `SIGKILL` recovery at any point.
- **Budget/time blast radius:** Hard `max_shift_seconds` and `max_task_timeout_seconds` ensure the shift stops cleanly and still produces a Morning Report before hitting API limits or submission deadlines.
