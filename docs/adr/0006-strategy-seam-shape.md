# Strategy plug-in seam: concrete shape

ADR-0004 promised a `Research Strategy` plug-in seam but v1 hard-wired knowledge-gap into the orchestrator. With two more strategies (`tree-decomposition`, `hypothesis-driven`) about to land, the seam is being made real. This ADR records the concrete shape we picked, since several of the choices are non-obvious and would otherwise invite "simplifications" that quietly re-couple the orchestrator to one strategy.

## What the seam is

A `Strategy<TState, TDecision>` interface implemented per strategy, registered in a `strategies` map keyed by name. Each strategy owns:

- its **state shape** (`TState`)
- its **supervisor decision schema** (`TDecision`) and prompt construction, including its own diff-style context compression (see ADR-0005, scoped to knowledge-gap)
- its **sub-researcher prompt builder** — task framing is per-strategy; the `submit_finding` tool contract is universal
- its **persistence files** — array of `{filename, save, load}`. Knowledge-gap → `gaps.json`. Tree-decomposition → `subtopics.json`. Hypothesis-driven → `hypotheses.json` + `investigations.json`
- its **renderer** (`renderRunning`, `renderDone`) colocated in the strategy folder
- its **writer** — each strategy owns its full report prompt (see "Per-strategy writers" below)

The orchestrator owns: brief generation, sub-researcher spawning, concurrency, budget enforcement, persistence directory layout, sources aggregation, iteration-artifact envelope, and `phase` lifecycle.

The unit of work flowing from supervisor to sub-researcher is a universal `DispatchItem = {id, question, subResearcherPrompt}` — every strategy ultimately closes *something* by spawning a sub-researcher, and the orchestrator only needs that triple to spawn it.

## Discriminated unions for `DeepResearchDetails` and `DeepResearchResult`

Both become discriminated unions keyed by `kind: "knowledge-gap" | "tree-decomposition" | "hypothesis-driven"`. Each strategy populates its own variant; the renderer dispatches on `kind` and delegates to the strategy's renderer module.

The alternative — generic `unitsOfWork: {open, inProgress, done, abandoned}` plus a `unitLabel` string — was rejected because hypothesis-driven legitimately has *two* lifecycles in play (hypotheses being judged, investigations being run), and a single counter erases the distinction users most want to see. The graph structure of units (parent/child relationships in knowledge-gap and tree-decomp, hypothesis→investigations in hypothesis-driven) is also strategy-shaped, and the discriminated union is what lets each strategy render its own forest/tree.

## Per-strategy writers

Each strategy owns its writer prompt and reads its state directly. The orchestrator provides shared helpers (sources aggregation, citation rendering, partial-banner formatting) but does not impose a shared `WriterInput` shape.

We considered a generic shared writer with a strategy-supplied "report shape hint" string. Rejected: the natural reports for the three strategies are structurally different — knowledge-gap is a synthesised narrative, tree-decomposition is a sectioned survey, hypothesis-driven is a verdict-by-verdict argument with evidence weighing. A shared skeleton plus a hint string would either flatten hypothesis-driven's evidence structure into prose (losing the point of picking that strategy) or accumulate per-strategy `if`-branches in the writer prompt. Three small writer modules with shared helpers is cleaner.

## Sub-researcher contract stays universal

`submit_finding` keeps its current schema (`{finding: string, sources, unresolved, confidence}`). Hypothesis-driven gets its structured evidence by *prompting* the sub-researcher to format its `finding` markdown with `VERDICT / EVIDENCE FOR / EVIDENCE AGAINST / CONFIDENCE` sections, not by giving sub-researchers a strategy-specific tool. This keeps sub-researcher subprocesses strategy-agnostic — `index.ts`'s `PI_DEEP_RESEARCH_ROLE=subresearcher` branch needs no awareness of strategy.

## Strategy selection UX

Tool parameter `strategy?: "knowledge-gap" | "tree-decomposition" | "hypothesis-driven"`. When `hasUI` and not `--resume` and the parameter is unset, the orchestrator calls `ctx.ui.select?.()` after the query is settled, before clarification, with one-liners describing each strategy. Headless default is `knowledge-gap`. On `--resume`, the strategy is read from `meta.json` and any param is ignored.

## Abort path (hypothesis-driven specific, generic mechanism)

A strategy's `decide()` may return a sentinel `{kind: "abort", reason}` (in practice only hypothesis-driven uses this, when the brief contains no falsifiable claims). The orchestrator distinguishes abort from `coverage stop` and `budget stop`: no partial report is produced, the run is marked aborted, `phase: "aborted"` is emitted, and the user gets an actionable message. A small generic mechanism for what is currently a hypothesis-driven concern, but worth preserving in the seam.

## Consequences

- Adding a fourth strategy is genuinely a self-contained folder change: new `strategies/{name}/` with state, decision schema, supervisor prompt, sub-researcher prompt builder, renderer, writer, persistence — plus one line in the strategies registry. The orchestrator does not change.
- The discriminated-union `details` shape leaks to anyone consuming `onUpdate` callbacks (including the JSON-RPC `details` envelope). Downstream tooling that wants strategy-agnostic counts must switch on `kind`. Acceptable cost; the alternative was lossy.
- Three writer prompts to keep aligned (citation style, partial-banner conventions). Mitigated by shared helpers in `orchestrator/writer-helpers.ts`; not eliminated.
- Iteration-artifact files (`iteration-NN.json`) embed the strategy's `decision` as opaque JSON. Post-hoc readers must consult `meta.json#strategy` to interpret. Already true for the per-strategy state files, so no new burden.
- Supervisor-context construction is strategy-internal. ADR-0005's diff-style scheme is now explicitly scoped to knowledge-gap; tree-decomposition and hypothesis-driven implement their own compression schemes appropriate to their state shapes. The cross-cutting *principle* ("compress history, keep current iteration full, keep open items full") is documented in CONTEXT.md but not enforced by the seam.
