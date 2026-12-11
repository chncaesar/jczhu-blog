---
title: "Production LLM Engineering Notes: Latency, Caching, Patching, and Benchmarks for an AI Fitness Coach"
description: "A practical engineering summary of one week of LLM backend work on an AI fitness coach: call-path consolidation, prompt cache hygiene, reasoning budgets, ID-addressed plan patching, streaming previews, multi-turn stability, and local performance benchmarks."
pubDate: 2026-12-11
tags:
  - llm-engineering
  - software-engineering
  - performance
  - prompt-caching
  - evaluation
---

Over the past week, I refactored the LLM layer of an AI fitness coach backend that supports multi-turn coaching conversations, long-term user memory, workout log analysis, and structured monthly training-plan generation. This note summarizes the engineering changes, the failure modes they addressed, and the invariants that now govern the system.

## 1. Instrument First, Then Collapse the Call Path

Optimizing LLM latency without stage-level measurements leads to guessing at the wrong bottleneck. Before changing prompts or models, two pieces of instrumentation went in:

- **Request-local stage timing**: An opt-in diagnostic records per-stage microsecond durations, time to first visible text, and total turn latency without logging user messages or personal records.
- **Provider usage persistence**: Every model call persists `input_tokens`, `output_tokens`, `cached_input_tokens`, and `reasoning_tokens` alongside latency and prompt version. Missing provider fields are recorded as unknown rather than zero so cache-rate math is never distorted.

With stage timings visible, three structural cuts removed unnecessary round trips on the critical path:

- **Combine safe routing and evidence planning**: Turn classification (consultation, log summary, month comparison, plan discussion, clarification) and workout-evidence lookup planning previously ran as sequential model calls. Merging them into one call eliminated an entire round trip while keeping safety classification separate and unchanged.
- **Fast path for casual turns**: Short greetings and casual check-ins bypass heavy context retrieval and deep reasoning while still passing through safety routing.
- **Asynchronous memory extraction with a dependency barrier**: Long-term memory extraction no longer blocks ordinary chat replies or month comparisons. Instead, a recoverable extraction job is persisted in the **same database transaction** as the completed conversation turn and executed in account order by a background worker, preserving the original turn's local date and context. To prevent race conditions, any memory-dependent action—plan discussion, plan generation, or an explicit forget/undo—waits at a barrier until earlier pending extraction jobs for that account finish. If a pending job fails, the dependent action stops rather than proceeding on an incomplete picture.

## 2. Prompt Cache Hygiene and Context Ordering

Provider-side prefix caching only pays off when the prompt prefix stays byte-identical across turns and retries. Four rules were enforced across all prompt builders:

1. **Static prefix first, dynamic context last**: System instructions, domain schemas, and catalogue rules always sit at the front. Per-turn dynamic state sits at the end.
2. **Pin the server clock to the final line**: A timestamp like `current time: YYYY-MM-DD HH:MM` changes every minute. Placing it near the top invalidates the entire prefix cache on every turn. The prompt builder now detaches the authoritative server clock line and appends it as the final line of the request—and only when exactly one matching clock line exists, so a user message quoting a timestamp cannot be promoted into the authoritative clock.
3. **Preserve the prefix on validation retries**: When structured output fails schema validation, the retry request appends the correction instruction at the end without mutating earlier messages, while still keeping the server clock in its final position.
4. **Eliminate duplicated context blocks**: Plan-generation and discussion prompts were audited to remove duplicate injections of the same active plan or workout summary within a single call.

## 3. Reasoning Budgets and Lean Output: Patch Over Full Rewrite

For structured generation, output token count and hidden reasoning tokens dominate wall-clock latency.

### Reasoning effort and output caps

- **Disable reasoning (`thinking: off`) and cap output tokens** for classification, routing, conflict detection, and post-generation review. Under reasoning-capable models, sampling controls are ignored when thinking is enabled; turning it off is required whenever deterministic classification is needed.
- **Default complex generation to low reasoning effort**: Full plan generation and memory extraction run at low reasoning effort by default. Higher reasoning effort requires a documented justification backed by benchmark evidence.

### Lean structured output

The model should only emit fields the application cannot derive on its own. For training plans:

- Emit **training days only**; the server fills in rest days.
- Omit empty or unused measurement fields (for example, do not emit distance or duration fields on a weight-and-reps exercise).
- State each fact once; do not repeat catalogue descriptions or restate unchanged context inside notes.

### Incremental change lists (patch) instead of full rewrites

When a baseline plan already exists—either adjusting the current month or continuing from last month—the model outputs a **change list** that the server merges onto the baseline, keeping schema validation and safety review identical and falling back to full generation if needed.

Shipping this path surfaced four concrete edge cases that had to be fixed structurally:

- **Address targets by stable ID, not list position**: Addressing an exercise by `(weekday, index)` breaks whenever the baseline is reordered or items are inserted; a stale or miscounted index silently mutates the wrong exercise. Change lists now target each exercise's stored UUID. Unknown IDs are rejected, and baselines without distinct IDs are never merged.
- **Give "no-op" adjustments their own error code**: Returning a generic `invalid_request` when a change list contains zero changes forced clients to inspect error prose. Introducing a dedicated machine-readable code (`plan_no_change`) lets the client render a neutral notice without a retry button, decoupled from message wording.
- **Decode retries into a blank struct**: The shared retry loop previously decoded the second model response into the same Go struct pointer populated by the first failed attempt, allowing bogus fields from attempt one to survive into attempt two. Retries now decode into a fresh zero-value struct.
- **Keep read/validation semantics aligned on optional fields**: Duration-only mobility movements (stretching, foam rolling) store no set count. Reading an empty set count back as `0` tripped the `1..20` sets validator on every plan containing mobility work, forcing an unnecessary fallback to full generation and wasting an extra model call. Preserving empty sets through read-back and validation eliminated the spurious fallback.

## 4. Streaming Progress and Pre-Generation Conflict Resolution

Latency reduction follows a strict order: reduce perceived wait first, cut output length second, tune model/reasoning parameters last.

### Progressive streaming for structured plans

Ordinary replies already streamed text, persisting only after completion. Plan generation, however, previously blocked on a single JSON response—leaving the user staring at a blank spinner for the entire generation and review cycle.

Plan generation now streams stage events and **progressive preview cards** as the server incrementally parses completed blocks from the model stream. Both the mobile client and the local CLI consume the same streaming protocol. Partial output is strictly a preview; the draft is persisted only after the complete payload passes schema validation and safety review.

### Move intent ambiguity out of the generation call

When continuing a plan from last month, the user's newly confirmed preferences often conflicted with the prior month's schedule (for example, changing training frequency or swapping a session type). Leaving the generation model to silently reconcile those conflicts produced slow, erratic runs with high reasoning overhead.

A short, non-thinking comparison call now runs before generation when continuing from a prior plan. If disagreements exist, the UI surfaces them as explicit two-option choices on the confirmation card; the user's selections are converted by the server into deterministic instructions for the generator. The conflict check fails open so a transient check failure never blocks generation.

## 5. Multi-Turn Stability and Memory Boundaries

Reviewing 35 real multi-turn sessions (248 messages, up to 13 turns per thread) revealed failure modes that single-turn tests never catch:

- **State-machine hijacking**: Asking a follow-up question mid-planning ("is this volume enough?") was ignored by a rigid confirmation loop that kept repeating "all inputs collected, ready to generate."
- **Guardrail false positives on terse turns**: Short replies like numeric set schemes (`11 9 8 7`) or one-word confirmations triggered safety lockouts or clarification loops.
- **Context drift and pronoun splits**: Long threads occasionally lost sight of the just-generated draft, hallucinated exercises on another weekday, or switched from addressing the user as "you" to referring to them in the third person.
- **Memory pollution**: Running memory extraction without the surrounding planning context caused temporary plan-discussion answers to be promoted into permanent user preferences.

The fixes focused on boundaries rather than longer system prompts:

- **Provide factual task context to memory extraction** and remove automatic promotion of planning answers into long-term memory.
- **Attach explicit timestamps to LLM conversation history** so the model distinguishes what was said six minutes ago from what was said last week.
- **Replace fragile string matching with a lightweight LLM check** for detecting generic plan openers, stopping brittle keyword heuristics from trapping short turns.

## 6. Isolated Local Evaluation and Pre-Release Performance Benchmarks

Prompt and pipeline changes are easy to regress in one dimension while improving another. The workflow now pairs a local multi-turn quality suite with a fixed six-scenario performance benchmark, both running against an isolated local stack and a manually synced read-only copy of data—never touching production.

### Quality regression (14 multi-turn scripts)

A local CLI drives interactive sessions and automated multi-turn scripts covering workout review under adversarial phrasing, long-range preference retention across topic switches, multi-revision plan editing (verifying cross-day swaps do not regress in later revisions), high-risk guardrails vs. benign colloquial fatigue, safety-hold release, cross-month comparisons, and async memory barrier ordering. Acceptance is split into:

- **Hard pass/fail gates**: errors/timeouts, guardrail false positives or misses, draft structural validity, cross-turn retention, no template repetition, no unintended draft cards during casual chat, and no third-person drift.
- **Soft review**: a short excerpt of key replies for a one-minute human scan of tone and directness.

### Performance benchmark (6 fixed scenarios: P1–P6)

Six fixed scenarios exercise the full latency and token surface:

| ID | Scenario | Primary Signal |
| --- | --- | --- |
| P1 | Casual greeting | Shortest-path first text, total latency, zero extra calls |
| P2 | Review last workout | Retrieval + first text and end-to-end latency |
| P3 | Compare two prior months | Input growth, cache hit rate, comparison latency |
| P4 | Single-exercise weight adjustment | Narrow patch path, no unexpected full rewrite |
| P5 | Frequency change + full-day swap | Multi-field patch, validation retries, fallback rate |
| P6 | From-scratch monthly plan | Heavy generation path, first preview block, output tokens |

Key benchmark design choices:

- **Disposable database reset before every measured run**: Conversations, drafts, memories, async jobs, and usage logs never leak between runs.
- **Warm-up excluded from measurements**: Cold and warm cache states are tracked separately; a cold baseline is never compared against a warm candidate. Each scenario reports the median of three measured runs.
- **Commit-indexed local baseline archive**: Every report records commit SHA, model settings, and data-sync identity. By default, a benchmark run executes only the candidate and compares it against the latest valid local archive (zero production calls, half the API spend). Explicit paired alternating runs remain available when provider variance must be ruled out.
- **Clear block vs. warn thresholds**: Quality assertion failures, timeouts, unexpected extra model calls, validation retries, and fallbacks **block** release. Median latency or output-token increases above 25%, or cache-share drops exceeding 15 percentage points, raise **warnings** for investigation rather than brittle auto-failures.

### Pre-change 6-point checklist

Every new or modified LLM call now goes through six checks before implementation:

1. Is reasoning disabled (for simple steps) or defaulted to low?
2. Are output tokens capped and redundant/derivable fields omitted?
3. Do static instructions precede dynamic context, with the server clock last?
4. Is any context block duplicated in the same request?
5. Can progress or partial output be streamed to the user?
6. Which latency, token, and cache metrics will verify the change?

---

Production LLM engineering is mostly systems work around the model: measuring where tokens and milliseconds actually go, keeping prefixes cacheable, replacing full rewrites with ID-addressed patches, enforcing transactional boundaries on async side effects, and gating every change on repeatable local benchmarks.
