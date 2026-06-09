# One-shot writer; no parallel section writing

The final `Report` is produced by a single LLM call (the writer) over the `Research Brief` plus all `Finding`s plus all `Source`s. Sections are not written in parallel by separate sub-agents.

## Why this is worth recording

Parallel section writing is the obvious "make it faster" optimization, and a future contributor will almost certainly suggest it. We've deliberately rejected it.

## Rationale

LangChain's open-deep-research and Cognition both report that parallelizing section writing produces disjoint, poorly-coordinated reports: section authors lack the cross-section context needed to keep tone, terminology, and narrative consistent. LangChain explicitly walked this back to a one-shot writer after experimenting. We adopt their conclusion.

Multi-agent parallelism is reserved for **research only** (independent `Sub-researcher`s closing independent `Knowledge Gap`s), where context isolation is a feature rather than a coordination problem.

## Consequences

- The writer must fit `brief + all findings + all sources` in its context window. Findings are already compressed by sub-researchers, which keeps this manageable for typical runs. If a run grows past the writer's context, the supervisor's budget enforcement should fire first.
- Writing latency is single-LLM-call bound. Acceptable for the scale of report we're producing (5-15 pages).
