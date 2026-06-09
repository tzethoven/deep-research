# Knowledge-gap as v1 Research Strategy; explicit Strategy plug-in seam

V1 ships a single `Research Strategy`: **knowledge-gap**. The supervisor maintains a living list of open `Knowledge Gap`s that evolves across iterations (gaps are closed, new gaps spawned by findings, priorities updated). The extension is structured so additional strategies plug in cleanly later, with the user choosing the strategy per invocation.

## Why a plug-in seam, not a single hard-wired loop

Different research questions warrant different loops. The seam is a small interface — strategies own (a) their state shape, (b) the supervisor decision schema and prompt, (c) the "done" predicate. The orchestrator framework owns brief generation, sub-researcher spawning, budget enforcement, persistence, citation tracking, and writing — none of which need to know which strategy is in use.

## V1 strategy: Knowledge-gap

Supervisor state is a list of `{id, question, status, priority, parentGapId?, finding?, sources?}`. Each iteration the supervisor picks pressing open gaps, dispatches `Sub-researcher`s in parallel for those that are independent, and updates the list from the returned `Finding`s — closing some, possibly opening new ones uncovered during research. Stops when no important gaps remain (coverage stop) or a budget is exhausted.

Best fit: investigations with unclear scope ("How does X work end-to-end?", "Why is Y happening?") and surveys that need follow-up depth.

## Planned future strategies (not in v1)

- **Tree-decomposition** (à la LangChain Open Deep Research / Anthropic Research). Supervisor decomposes the brief once into independent sub-topics up front, fans out parallel sub-researchers, and may spawn follow-ups based on coverage reflection. State is a flat list of sub-topic results. Best fit: surveys and explicit comparisons ("Compare X vs Y vs Z", "State of the art in W"). Simpler and faster than knowledge-gap when the brief decomposes cleanly.
- **Hypothesis-driven** (à la BioDisco and related scientific-method agents). Supervisor maintains hypotheses, each with a confidence score plus supporting and contradicting evidence. Each iteration designs queries to confirm or falsify the current hypotheses; sub-researchers return evidence rather than topic findings. Stops when hypotheses are stable, falsified, or supported above threshold. Best fit: truth-seeking and verification ("Is claim Z really true?", "Does A cause B?"). Awkward for surveys; trickiest to prompt-engineer of the three.

## Consequences

- The orchestrator is strategy-agnostic; adding a strategy is local change confined to one strategy module.
- The user-facing "choose your strategy" UX (deferred from v1 since only one strategy ships) will be a tool parameter and slash-command flag once ≥2 strategies exist.
- Persisted run directories include a `strategy` field so post-hoc inspection knows how to interpret `gaps.json` (or its strategy-specific equivalent).
