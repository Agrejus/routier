# Formal and Property Testing

Status: Implemented. Heavy runs (mutation, 10,000-case runs, large TLC models, long fuzzing) still to run.
Date: 2026-12-11

## Where things live

| Kind | Location | Run |
| --- | --- | --- |
| TLA+ models | `tooling/formal/tla/<Name>/` (8 models) | `npm run formal:tlc`, `npm run formal:tlc:large` |
| Trace checking | `tooling/formal/src/trace/` | `npm run test:formal` |
| Linearizability | `tooling/formal/src/linearizability.ts` | `npm run test:formal` |
| Statecharts | `tooling/formal/charts/`, tests in `*.chart.test.ts` | `npx jest` |
| Chart diagrams | `docs/concepts/lifecycle-charts.md` | checked by `npm run test:formal` |
| Shared arbitraries | `tooling/test-utils/src/arbitraries/` | |
| Store model kit | `tooling/test-utils/src/storeModel/` | `npx jest` |
| Query property kit | `tooling/test-utils/src/queryProperties.ts` | `npx jest` |
| Property tests | `*.properties.test.ts`, `*.metamorphic.test.ts`, `*.model.test.ts`, `*.schedule.test.ts` | `npx jest`; nightly `npm run test:properties:nightly` |
| Fuzzing | `tooling/formal/fuzz/` | `npm run fuzz -- expression --seconds 600` |

The defects these checks found are #73 to #103 in `specs/known-defects.md`.

## Summary

This spec adds four kinds of testing to routier:

| Kind | Tool | What it proves |
| --- | --- | --- |
| Model checking | TLA+ with the TLC model checker | A protocol design is safe in every interleaving, not only the ones a test happens to run. |
| Statecharts | XState | A lifecycle has only the states and transitions we drew, and tests cover every path. |
| Property-based testing (PBT) | fast-check | An invariant holds for generated inputs, and a failure shrinks to a small case. |
| Other | metamorphic tests, fuzzing, trace checking | Gaps the three above leave open. |

It extends `specs/testing.md`. That spec planned fast-check in section 1.2. Today only one test uses it.

## Current state

| Fact | Value |
| --- | --- |
| fast-check | `^4.9.0` in the root `package.json`; used by 1 file: `plugins/memory/src/tests/queryProperties.test.ts` |
| TLA+ specs | none |
| Statecharts | none |
| Mutation testing | Stryker, one config per area in `tooling/stryker/` |
| Java (needed by TLC) | not installed on the dev PC |

## Principles

1. Model the parts where order and timing matter. Leave plain data code to PBT.
2. Every model links to the code it describes, and a test checks that the code still matches it.
3. A model that nobody runs in CI rots. Every model gets a CI job.
4. A failing generated case becomes a pinned regression test.
5. Long runs (TLC, PBT with many runs, mutation) run on clustergigabyte through `gigabyte-run`.

## Where each kind fits

### Choosing a kind

Ask these questions about the code, in order. Use the first kind that fits.

| If the code... | Use | Why |
| --- | --- | --- |
| has 2 or more actors that interleave, and a rule that must never break | TLA+ for the design, then `fc.scheduler` on the code | Tests run a few orders. TLC tries every order in a small model. |
| has named modes and a fixed set of moves between them | Statechart | The chart is the list of allowed moves, and its paths are the tests. |
| has a pair of inverse functions (encode and decode) | PBT roundtrip | `decode(encode(x))` equals `x` for any generated `x`. |
| has a simple second way to get the same answer | PBT differential | Compare the real code with the simple version on generated input. |
| has no simple second way, but known relations between answers | Metamorphic | Example: adding `&& true` to a filter does not change the result. |
| reads strings or bytes from outside | Fuzzing | Finds crashes and hangs that typed generators do not reach. |
| keeps state across many calls | `fc.commands` model test | Random call sequences against a simple model. |

`fc.scheduler` is the bridge between TLA+ and the code. It lets fast-check pick the order in which promises resolve, so a race TLC finds in the model becomes a test against the real code.

### Placement map

| Area | Primary | Also | Skip |
| --- | --- | --- | --- |
| `core/src/expressions` (parser, tokenizer) | PBT roundtrip and differential against the closure | fuzzing; metamorphic | TLA+, charts |
| `core/src/codegen` | PBT invariants over generated schema shapes | Stryker | TLA+, charts |
| `core/src/schema` (`SchemaDefinition`, `standardJsonSchema`) | PBT: an entity that fits the schema passes the JSON Schema, and one that breaks a rule fails it | differential against a JSON Schema validator | TLA+ |
| `core/src/transfer` (`ChunkEncoder`, decoder, plan) | PBT roundtrip across chunk boundaries (`CHUNK_ROWS`) and zero-row results | fuzz the decoder with damaged input | charts |
| `core/src/plugins/query` (`join`, `QueryOptionsCollection`) | PBT differential against plain JS | metamorphic | TLA+ |
| `core/src/pipeline` (`TrampolinePipeline`) | PBT: random sync and async step chains give the same result and keep the stack flat | | TLA+ |
| `CacheDbPlugin` | TLA+ T7 (read and invalidate race) | `fc.scheduler` repro | charts |
| `BatchingDbPlugin` | TLA+ T4 | linearizability check | |
| `ConcurrencyDbPlugin` | TLA+ T3 | `fc.commands` with 2 stores | |
| `RetryDbPlugin` | PBT: a write is never retried, a read retries up to the limit | | TLA+ |
| `schema/communication/broadcast.ts` | TLA+ T6 | `fc.scheduler` with 2 channels | |
| `datastore/src/change-tracking` (`ChangeTracker`, `ImmutableUpdates`) | Statechart S3 | `fc.commands` against a plain-object model | TLA+ |
| `datastore/src/queryable` (`cursor`, `conjuncts`) | Metamorphic: pages read with `cursor()` join into the full sorted result; reordered conjuncts give the same rows | PBT differential | TLA+ |
| `datastore/src/views/View.ts` | TLA+ T8 (a view never goes backwards; views on one plugin never collide) | Statechart S4 | |
| `datastore/src/search` (`tokenize`, `FullTextSearchIndexer`) | PBT differential against a plain token scan | metamorphic (word order, case) | TLA+ |
| `datastore` soft delete and audit | `fc.commands` model test | | |
| `plugins/replication` | TLA+ T1, T2, T5; Statechart S1 | fault injection; trace checking | |
| `tooling/sync-server` | The server side of the T2 model and trace replay | PBT differential: `filter.ts` against the client filter | |
| `plugins/sqlite/src/connections.ts` (`KeptConnection`) | Statechart S5 (closed, opening, open, idle, closing) | `fc.scheduler` for open and idle-close races | |
| Worker channels (`sqlite/drivers/wasmChannel.ts`, `pglite/codedReadChannel.ts`) | PBT: reordered or dropped chunks raise an error and never return wrong rows | Statechart for each pending request | TLA+ |
| `plugins/file-system` (`loadState`) | Statechart S6 (unloaded, loading, loaded) | `fc.scheduler` for overlapping saves (defect #18) | |
| Storage plugins (sql-core, sqlite, postgres, mysql, mongodb, pouchdb, dexie, pglite) | `fc.commands` store model through the contract kit | PBT query differential | TLA+ |
| `plugins/encryption` | PBT roundtrip; equal plain text gives different cipher text | | |
| Framework bindings (react, vue, svelte, solid, angular, lit, tanstack-query) | Statechart S4 for subscribe and dispose only | | PBT, TLA+ |
| `plugins/devtools`, `cli` | Existing tests are enough | | all four |

### Suspected race to check first

`CacheDbPlugin.query` stores a miss result when the inner read returns. `bulkPersist` clears the cache before and after the write. It does not track reads in flight. So this order looks possible:

```
read R: cache miss ──► inner read sees old rows ─────────────────► store old rows
write W:                 clear ──► inner write ──► clear ──► done
```

The old rows then stay cached until LRU eviction. This is unverified. It is the first target for T7: a TLC model should show the order, and an `fc.scheduler` test should reproduce it.

## Part 1. TLA+ and TLC

### 1.1 Targets

Each target is code with concurrent actors, retries or partial failure.

| # | Model | Code | Safety properties | Liveness properties |
| --- | --- | --- | --- | --- |
| T1 | `UnsyncedQueue` | `plugins/replication/src/UnsyncedQueue.ts` | Confirming an old send never deletes a newer local edit (compare-and-delete by `revision`). A remove is never resurrected by revalidate. Confirming a change retires only older changes (`seq`). | Every change is confirmed or dead-lettered once the network recovers. |
| T2 | Stale-while-revalidate sync | `HttpSwrDbPlugin.ts`, `conflictSettler.ts`, `adoptEtags.ts` | Revalidate never overwrites an unsynced local change. A conflict is never settled silently. | Local and remote agree once writes stop and the network recovers. |
| T3 | Optimistic concurrency | `core/src/plugins/ConcurrencyDbPlugin.ts` | No lost update: a stale write is always rejected with `OptimisticConcurrencyError`, even after a remove and re-add or an unchecked write (`FreshTokens`). The version only grows while every write is checked. | none |
| T4 | Write batching | `core/src/plugins/BatchingDbPlugin.ts` | With `isAtomic`, a failed batch rerun applies each item exactly once. Without it, batches hold one write. | Every queued write is answered. |
| T5 | Mirrored writes | `plugins/replication/src/PluginSyncEngine.ts` | With `after-all` acks, no caller sees success before every mirror applied. | none |
| T6 | Cross-tab sync | `core/src/schema/communication/broadcast.ts` | Each tab sees every committed change once. | Tabs agree once writes stop. |
| T7 | Read cache | `core/src/plugins/CacheDbPlugin.ts` | After a write completes, no cached entry holds rows read before it. | none |
| T8 | View writes | `datastore/src/views/View.ts` | A view never stores an older snapshot after a newer one. Two views on one plugin never write at once. | Every view reflects the last save. |

Start with T7. It is small, and it may find a real bug (see "Suspected race to check first"). Then T1. It holds the most rules in one place, and its comments already list the invariants.

### 1.2 Layout

```
tooling/formal/
  tla/
    UnsyncedQueue.tla       the model
    UnsyncedQueue.cfg       constants and properties for TLC
    MC_UnsyncedQueue.tla    small finite model for CI
  run-tlc.mjs               runs TLC and fails on any violation
  traces/                   recorded traces from tests (see 1.4)
```

### 1.3 Running TLC

- Pin one `tla2tools.jar` version and check its SHA-256 before use.
- Run with a pinned JRE in a container, so the dev PC needs no Java.
- Local run: `gigabyte-run npm run formal:tlc`.
- CI: PR runs a small model (2 actors, 2 entities, 3 steps). Nightly runs a larger one.
- A TLC counterexample prints as a step list and fails the job.

### 1.4 Keeping the model and the code in step

A model proves the design. It does not prove the code. Two checks close that gap:

1. **Trace checking.** A test helper records each step the real `UnsyncedQueue` takes (enqueue, send, confirm, fail, revalidate). TLC then checks that the trace is a legal behavior of the model.
2. **Shared action names.** The model's actions and the trace events use the same names. A rename in one place fails the trace check.

## Part 2. Statecharts

### 2.1 Targets

| # | Chart | Code | States (first draft) |
| --- | --- | --- | --- |
| S1 | Queued change | `UnsyncedQueue.ts` | queued, sending, confirmed, retrying, dead-lettered, superseded |
| S2 | Plugin lifecycle | `IDbPlugin` implementations | created, ready, busy, destroyed |
| S3 | Entity change tracking | change tracker and `saveChanges` | clean, dirty, saving, clean again, failed |
| S4 | Subscription | live queries and views | idle, subscribed, recomputing, disposed |
| S5 | Kept SQLite connection | `plugins/sqlite/src/connections.ts` | closed, opening, open, idle, closing |
| S6 | File-system load | `plugins/file-system/src/FileSystemDbCollection.ts` | unloaded, loading, loaded |

### 2.2 How charts drive tests

1. Write the chart with XState in `tooling/formal/charts/`.
2. Generate paths through the chart with the XState graph tools.
3. Run each path against the real code with an adapter. The adapter checks that the code is in the state the chart says after each step.
4. CI fails when a path finds a state the chart does not allow.

Charts are test assets only. Production code does not import XState.

### 2.3 Docs

Export each chart as a diagram into the docs, so the drawing in the docs is the one the tests run.

## Part 3. Property-based testing with fast-check

### 3.1 Shared arbitraries

Add `tooling/test-utils/src/arbitraries/`:

| Arbitrary | Makes |
| --- | --- |
| `schemaShape` | schema definitions over the shape catalog in `specs/testing.md` 1.1 |
| `entityFor(schema)` | entities that fit a compiled schema |
| `filterSource` | filter arrow functions as source text (moved from `queryProperties.test.ts`) |
| `queryOptions` | sort, skip, take, map and aggregate options |
| `changeOps` | sequences of add, update and remove |

### 3.2 Properties

| Area | Property |
| --- | --- |
| Expression parser | Parse then serialize gives back an equal tree. Any string parses to a correct tree or to `NOT_PARSABLE`, never a wrong tree. |
| Codegen | The invariants in `specs/testing.md` 1.1 (roundtrip, clone isolation, compare, hash, enrich, merge, strip) over generated shapes and entities. |
| Query translation | Each plugin returns the same result as plain JS over the same data (extends the memory test to every plugin in the contract kit). |
| Transfer codec | Encode then decode gives back the same value. |

### 3.3 Model-based tests

Use `fc.commands` to run random sequences of operations against a real store and a simple model side by side:

- **Store vs. map model:** add, update, remove, query and `saveChanges` against each plugin. After each step the store must match the model.
- **`UnsyncedQueue` vs. the TLA+ model's rules:** enqueue, send, confirm, fail and revalidate in random order with a fake network.
- **`ConcurrencyDbPlugin` with two stores:** random reads and writes. A lost update fails the test.

### 3.4 Run sizes

| Tier | Runs per property |
| --- | --- |
| PR | 100 |
| Nightly | 10,000, on clustergigabyte |

A failing seed and path go into the test file as a fixed regression case.

## Part 4. Other kinds of testing

| Kind | Where | Check |
| --- | --- | --- |
| Metamorphic | queries | Adding `&& true` to a filter, or reordering `&&` terms, does not change results. `take(n)` returns a prefix of the full sort. |
| Coverage-guided fuzzing | expression parser and tokenizer, transfer codec decode | No crash, no hang, no wrong tree. Uses Jazzer.js on clustergigabyte, nightly. |
| Fault injection | replication | Extend `chaos.test.ts` with fast-check-chosen drop, delay, reorder and duplicate faults. |
| Linearizability | `BatchingDbPlugin`, `ConcurrencyDbPlugin` | Record concurrent call histories and check that some serial order explains them. |

## CI tiers

| Tier | Adds |
| --- | --- |
| PR | small TLC models, chart paths, PBT at 100 runs |
| Nightly | large TLC models, PBT at 10,000 runs, fuzzing, trace checks over the stress suite |
| Release | everything above, plus mutation runs over the new test areas |

## Phases

| Phase | Deliverable | Exit criteria |
| --- | --- | --- |
| 1 | Shared arbitraries; parser and codegen properties | Properties pass at 10,000 runs; Stryker shows no new survivors in `core/src/expressions` |
| 2 | `fc.commands` store model over the plugin contract kit | memory, sqlite and dexie pass |
| 3 | T7 cache model and `fc.scheduler` repro, then T1 `UnsyncedQueue`; TLC in CI; trace checking | TLC finds no violation, or each violation has a fix and a pinned test |
| 4 | S1, S2, S5 and S6 statecharts with generated path tests | Every chart transition is covered |
| 5 | T3, T4 and T8 models; metamorphic tests; fuzzing | Nightly jobs are green |
| 6 | T2, T5, T6 models; S3, S4 charts | Nightly jobs are green |

Phase 1 first: it reuses tools the repo already has and pays off at once. Phase 3 is the first that needs new tools.

## Open questions

1. Does CI run TLC on GitHub runners, or only on clustergigabyte?
2. Should the TLA+ models use plain TLA+ or PlusCal? PlusCal reads like code. Plain TLA+ fits trace checking better.
3. Should XState be a root dev dependency, or live only in a `tooling/formal` workspace?
4. Do the charts in the docs replace any hand-drawn diagrams there today?
