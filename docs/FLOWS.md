> **Docs:** [README](../README.md) · [PRD](PRD.md) · [TRD](TRD.md) · [DESIGN](DESIGN.md) · [ARCHITECTURE](ARCHITECTURE.md) · **FLOWS** · [CODEBASE_MAP](CODEBASE_MAP.md) · [DECISIONS](DECISIONS.md) · [TASKS](TASKS.md) · [GUARDRAILS](GUARDRAILS.md) · [TESTS-INSTRUCTIONS](TESTS-INSTRUCTIONS.md)

# Execution Flows — NightShift Gatekeeper

---

## 1. Full Overnight Shift Flow

```mermaid
sequenceDiagram
    participant CLI as NightShift CLI
    participant DB as SQLite State Store
    participant OM as Omega Crew
    participant SQ as SonarQube
    participant TR as Tirion (Headless)
    participant GIT as Git + GitHub Fork

    CLI->>DB: Create/resume run_id + freeze base_commit
    CLI->>DB: recover_interrupted_tasks()
    CLI->>SQ: Capture baseline metrics & open issues/hotspots
    SQ-->>OM: Issue list
    OM->>DB: Persist prioritized queue (idempotent upsert)

    loop While queue not empty and within shift budget
        OM->>DB: Claim next pending task -> in_progress
        OM->>GIT: Ensure clean checkout & create branch nightshift/<id>
        OM->>TR: Invoke tirion --prompt (issue + rule + test cmd + last_error)
        TR-->>OM: Patch applied + exit status
        OM->>OM: Check guardrails (paths, max diff, secrets)
        alt Guardrail pass
            OM->>DB: Transition -> testing
            OM->>GIT: Run pytest + coverage
            alt pytest pass
                OM->>DB: Transition -> verifying
                OM->>SQ: Trigger scan & poll quality gate + issue status
                alt Target issue resolved & no new blocker/critical
                    OM->>GIT: Commit, push to fork, gh pr create --draft
                    OM->>DB: Transition -> pr_opened (save pr_url)
                else Gate/issue failed
                    OM->>DB: Increment attempts, store exact Sonar diagnostics
                    OM->>OM: Retry if attempts < max_retries, else revert -> needs_human
                end
            else pytest failed
                OM->>DB: Increment attempts, store pytest failure tail
                OM->>OM: Retry if attempts < max_retries, else revert -> needs_human
            end
        else Guardrail failed
            OM->>GIT: Revert branch cleanly
            OM->>DB: Transition -> needs_human (log violation)
        end
        OM->>OM: Sleep configured pacing delay
    end

    OM->>SQ: Capture final metrics snapshot
    OM->>DB: Mark run completed
    OM->>CLI: Generate MORNING_REPORT.md + morning_report.html
```

## 2. Pull-the-Plug Crash Recovery Flow

```mermaid
flowchart TD
    START["Process restarts after SIGKILL / power loss"] --> LOAD["Open state/nightshift.db (WAL)"]
    LOAD --> FIND{"Any tasks in in_progress / testing / verifying?"}
    FIND -- No --> RESUME["Resume next pending task"]
    FIND -- Yes --> CHECKPR["gh pr list --head branch_name"]
    CHECKPR -- "PR already exists" --> MARKPR["Mark pr_opened, save pr_url, log recovery_pr_reconciled"]
    CHECKPR -- "No PR yet" --> RETRIES{"attempts >= max_retries?"}
    RETRIES -- Yes --> HUMAN["Reset git to base_commit, mark needs_human"]
    RETRIES -- No --> REQUEUE["Reset git to base_commit, set pending (priority), log recovery_requeued"]
    MARKPR --> INC["Increment runs.recovery_count"]
    HUMAN --> INC
    REQUEUE --> INC
    INC --> RESUME
```

## 3. Closed-Loop SonarQube Retry Flow

1. Attempt 1 sends Tirion: exact file, line, rule ID, SonarQube message, rule description (if fetched), allowed files, and `pytest` command.
2. On failure, **do not** send a vague "try again." Extract:
   - If `pytest` failed: failing test names + concise traceback tail.
   - If SonarQube failed: exact unresolved/new issue key, rule ID, line number, and message.
3. Pass that structured diagnostic block in Attempt 2/3 so Tirion fixes the root cause instead of oscillating.
4. Track diff hash across retries; if Tirion produces an identical failing diff twice, abort early to `needs_human` (prevents wasted overnight tokens).
