# Knowledge-gap supervisor sees a diff-style view of run state, not full state

**Scope:** this ADR describes the knowledge-gap `Research Strategy` only. Per ADR-0006, supervisor-context construction is strategy-internal; tree-decomposition and hypothesis-driven implement their own compression schemes appropriate to their state shapes. The cross-cutting *principle* below applies to all strategies but the implementation does not generalise.

For knowledge-gap: each iteration the `Supervisor`'s structured LLM call receives the `Research Brief`, the open `Knowledge Gap`s in full, the latest iteration's `Finding`s in full, and **only one-sentence summaries of older closed gaps** (whose full findings live in `gaps.json` on disk for the writer). It never re-reads the full text of findings from earlier iterations.

## Why this is worth recording

A naive implementation passes "the full state" to the supervisor each iteration — open gaps, closed gaps, all findings. By iteration 5–6 this scales linearly with run length, blows past rate limits, and re-pays attention cost on information the supervisor has already integrated. Future contributors will look at the supervisor input shape and may "fix" it by simplifying to full state. This ADR exists to stop that.

## Considered Options

- **Full state every iteration**: simple, but token cost grows linearly with iteration count. Hits supervisor context limits and TPM rate limits on long runs.
- **Summary-only for everything**: cheapest, but the supervisor loses the detail it needs to open well-formed follow-up gaps based on what was just discovered.
- **Diff-style (chosen)**: mirrors LangChain's open-deep-research context engineering. Latest findings get full fidelity (where the next-step reasoning happens); older closed gaps are summaries because their full detail is already banked on disk and only the writer needs it.

## Consequences

- Token cost per iteration scales with `open gaps + new findings`, not with run length.
- The supervisor cannot re-reason over old finding details. If a strategy ever needs that, the right move is to spawn a fresh `Sub-researcher` with the relevant gap re-opened, not to inflate the supervisor's context.
- `gaps.json` is the source of truth for the writer; the supervisor's view is a derived projection.
- The general principle — *compress history, keep current iteration full, keep open items full* — is reused by other strategies but each owns its own implementation. See `strategies/{name}/supervisor-prompt.ts` for each strategy's specific scheme.
