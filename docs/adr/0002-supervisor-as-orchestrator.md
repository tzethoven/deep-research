# Supervisor is a TypeScript orchestrator, not a spawned agent

The `Supervisor` is plain TypeScript code in the extension that drives the research loop and makes one structured LLM call per `Research Iteration`. It is **not** a spawned `pi` agent. Only `Sub-researcher`s are spawned subprocesses.

## Considered Options

- **Supervisor-as-agent**: spawn a `pi` process for the supervisor with privileged tools like `dispatch_researcher`, `update_gaps`, `finalize`. Rejected — pi's `--tools` flag *restricts* tools, it doesn't inject new ones, so this would require additional plumbing for the child process. It also makes hard budgets and compression aspirational (enforced via prompt) rather than guaranteed.
- **Supervisor-as-orchestrator (chosen)**: each iteration is a structured LLM call from the parent process: input = current gap list + latest findings; output = updated gaps + dispatch decisions + done flag. Budgets, parallelism caps, persistence, and stop conditions are enforced deterministically in code. Sub-researchers remain spawned `pi` subprocesses for context isolation.

## Consequences

- Budgets (iterations, sub-researchers, concurrency, USD, wall-clock) are guaranteed, not hoped for.
- The supervisor's "thinking" is auditable: every iteration's structured decision is persisted to the run directory.
- Adding a new `Research Strategy` means writing a new supervisor decision schema + prompt, not building a new agent harness.
- The supervisor cannot use arbitrary tools mid-iteration — by design. If a strategy ever needs the supervisor to also browse, that's a signal the strategy should be redesigned to dispatch a sub-researcher instead.
