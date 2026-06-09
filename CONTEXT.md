# Deep Research Extension for pi

A pi coding-agent extension that takes a user research query and produces a cited, well-structured report by running an iterative knowledge-gap research loop with parallel sub-researchers.

## Language

**Research Brief**:
The canonical, focused statement of what the user wants researched. Compresses the raw query and any clarification dialog into a single artifact that is the north star for the entire run.
_Avoid_: prompt, query (when referring to the brief specifically)

**Knowledge Gap**:
A specific, currently-unanswered sub-question whose closure advances the brief. Has a lifecycle: `open → in-progress → closed | abandoned`. The unit of work dispatched to a sub-researcher.
_Avoid_: subtopic, subquestion, task

**Sub-researcher**:
A spawned `pi` subprocess tasked with closing exactly one knowledge gap. Has web tools only (`web_search`, `web_fetch`). Returns a compressed finding plus sources. Always a leaf in the orchestration tree.
_Avoid_: research subagent, worker, child agent

**Supervisor**:
The orchestrator that maintains the gap list and decides each iteration which gaps to dispatch and when to stop. It is **not** an agent — it is TypeScript code in the extension that makes a single structured LLM call per iteration. Its decisions are then executed deterministically.
_Avoid_: research agent, planner, controller

**Research Iteration**:
One supervisor decision plus the parallel sub-researcher batch it dispatches. The unit counted by `maxIterations`.
_Avoid_: round, step, turn

**Research Strategy**:
The plug-in seam defining (a) the state shape the supervisor maintains, (b) the schema of supervisor decisions, (c) the sub-researcher prompt construction, (d) the writer prompt, (e) the renderer, and (f) the on-disk persistence files. Three strategies ship: `knowledge-gap`, `tree-decomposition`, `hypothesis-driven`. See ADR-0004 (rationale), ADR-0006 (concrete shape).
_Avoid_: research mode, search strategy (which is about query techniques)

**Sub-topic** (tree-decomposition only):
A single branch of the up-front decomposition of the brief. Lifecycle: `open → in-progress → researched | abandoned`. Note `researched`, not `closed` — there is no separate supervisor-judges-it-done step; a returned finding is sufficient. Sub-topics may have a `parentTopicId` when spawned as a follow-up by a later reflect iteration.
_Avoid_: subtopic gap, branch (overloaded)

**Hypothesis** (hypothesis-driven only):
A falsifiable claim derived from the brief. Carries a confidence in `[-1, +1]` (negative = leaning falsified, positive = leaning supported), a running rationale string updated each iteration, and references to the `Investigation`s that have probed it. Lifecycle: `active → supported | falsified | abandoned`. Distinct from an `Investigation`: hypotheses are *judged*, investigations are *run*.
_Avoid_: claim (used informally; reserve `Hypothesis` for the typed entity), theory

**Investigation** (hypothesis-driven only):
A single unit of work probing one hypothesis. Carries a `query` (the question dispatched to the sub-researcher) and an `intent: "confirm" | "falsify" | "explore"` that shapes the sub-researcher's prompt. Lifecycle: `open → in-progress → complete | abandoned`. One hypothesis may be probed by multiple investigations across iterations.
_Avoid_: experiment (we do literature review, not experiments — see scope note below), test

**Run**:
A single end-to-end invocation of the deep-research tool, identified by a `runId` and backed by a persistent run directory.

**Run Directory**:
`./deep-research/{timestamp}-{slug}/` — holds `brief.md`, `gaps.json`, per-iteration artifacts, `sources.json`, and the final `report.md`. Enables `--resume` and post-hoc inspection.

**Finding**:
The compressed answer a sub-researcher returns for the one gap it was assigned. Distinct from raw search results, which are discarded at the sub-researcher boundary and never reach the supervisor.
_Avoid_: result, output, answer

**Source**:
A `{url, title, excerpt}` triple tied to a finding and surfaced as a citation in the final report.
_Avoid_: reference, link

**Report**:
The final one-shot synthesis written to `report.md`. Composed by the writer in a single LLM call from the brief plus all findings plus all sources.

**Budget**:
A hard, code-enforced cap on a quantitative resource (iterations, sub-researchers, concurrency, USD, wall-clock). Distinct from coverage-based stopping. Hitting a budget produces a partial report marked as such.

**Coverage Stop** vs **Budget Stop** vs **Abort Stop**:
Three stop modes. Coverage stop = supervisor signals `done` because no important gaps remain. Budget stop = code halts the loop because a budget was exhausted; report is marked partial and lists unresolved gaps. Abort stop = strategy returns a sentinel `{kind: "abort", reason}` from `decide()`, signalling the brief is incompatible with the chosen strategy (currently only hypothesis-driven uses this, when the brief contains no falsifiable claims); no report is produced and the run is marked aborted with an actionable message.

## Notes on overloaded terms

- **agent** in this extension's docs always refers to a spawned `pi` subprocess (= a sub-researcher). The supervisor is explicitly *not* called an agent. This avoids confusion with the broader pi `subagent` extension's usage.
- **strategy** in this extension means "research strategy" (the supervisor-state plug-in), never query-construction technique.
- **gap** vs **sub-topic** vs **hypothesis** are *different units of work in different strategies*, not synonyms. The orchestrator refers to them generically as `DispatchItem`s when spawning sub-researchers.

## Scope notes

- **Hypothesis-driven is a literature-review tool, not an experiment-running tool.** Sub-researchers gather evidence from the web; they do not propose or run experiments. The brief should contain claims that can be tested against existing literature.
- **Supervisor-context compression principle.** All strategies follow the same intuition: keep the current iteration's findings in full, keep the still-active items in full, compress prior history. Each strategy implements this differently to fit its state shape; see ADR-0005 (knowledge-gap) and per-strategy `supervisor-prompt.ts` files.
