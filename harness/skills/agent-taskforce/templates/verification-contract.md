# Hard-invariant check note (strictly opt-in)

Do **not** use pre-implementation checkbox contracts for ordinary or open-ended work—closed checklists invite proxy gaming and form-filling. Use a short note like this **only** for deterministic hard invariants (money/ledgers, auth/security, data migrations, external specs) or custom measurement instruments where writing exact failure conditions upfront prevents costly rework.

- **Invariant / target state:** exact environment or data invariant that must hold.
- **Reference / baseline & hard cases:** real baseline or hard test cases to compare against.
- **Failure & false-success conditions:** concrete `target-failure` states, `measurement-invalid` conditions (broken harness/empty output), and opposite/unmeasured quality dimensions to probe against proxy capture.
- **Measurement controls (only when measurement is the deliverable):** labeled two-way calibration set and raw-evidence path (`references/06-quality-and-evals.md`).
