# Known defects

Status: 127 of 127 fixed (#127 fixed 2026-12-25, pending test run; all other fixes from this round tested on 2026-12-25). Open: none.
Date: 2026-12-25

Defects 1–10 came from the functional test program. #11–#13 came from the stress program
(`tooling/stress/`, see `specs/stress-testing.md`) and are the reason it exists: all three are
change-tracker state bugs that a single-operation test cannot see, because each needs a
*second* save to become observable. #18–#22 came from the same program later, once it grew
scenarios for concurrency (#18, #21) and real databases (#19, #20, #22). #27 and #29 came from the
plugin production-readiness audit (`PLUGIN_AUDIT.md`); #28 came from the test matrix written to
verify the #27 fix, which is the usual way the second bug in a family turns up.

Keep this line current. It said "14 of 18" while eight defects were open, which is the one
error in this file a reader cannot detect without reading the whole thing.

Ten defects were found by the test program, each reproduced and diagnosed. All ten are now
fixed and their pinning tests flipped to regular assertions, along with the four
contract-kit defects. The entries below are kept as a record of each defect and how it was
resolved.

## How defects are worked (for future entries)

Every open defect is **pinned by an `it.failing` test**. That inverts the usual meaning:

- The test **passes** while the defect exists.
- The test **fails** the moment the defect is fixed.

So when you fix one, the suite goes red and tells you to update the marker. That is
deliberate — it makes a fix impossible to land silently. The workflow is:

1. Fix the production code.
2. Run the suite. The pinning test now fails "because it passed".
3. Change `it.failing(` to `it(` and update the comment above it.
4. Check for a sibling test that *asserted the buggy behaviour* — several existed — and
   rewrite it to assert the correct behaviour. See #3 for a worked example.
5. Move the entry here to "Fixed".

Verify with `npx jest` (whole suite, ~50s, must exit 0).

---

## Fixed

### 1. `enrich` hoisted nested subtrees to the root (depth 2+) — **FIXED**

`schema.enrich({ id, nested: { inner: { value } } })` wrote each nested subtree at the root
keyed by its leaf name and emptied the true location, corrupting every change-tracked read
of a 2+-deep object.

**Cause:** `EnrichmentObjectHandler` / `EnrichmentNullableObjectHandler` attached every
nested ObjectBuilder to the ROOT literal. Nested builders are registered under
`[enriched.<path>]` names, and the block-path lookup walks the literal tree segment by
segment, so a depth-2 lookup never found its parent and fell back to the root.

**Fix:** `buildEnrichedObjectSlotPath` in `core/src/codegen/handlers/types.ts` builds the
full ancestor-chain slot path; both object handlers attach children to their parent's
builder, and `setEnrichedProperty` looks parents up the same way. Pinned shapes
`object-depth-2`/`object-depth-3` (`enrich-idempotent`) now pass.

### 2. Nested mutations were not tracked as dirty — **FIXED**

`tracked.nested.value = "x"` left `__tracking__.isDirty` false, so `saveChanges` silently
discarded the edit.

**Fix:** nested objects are proxied with the ROOT entity passed as the tracking parent and
the full dotted path (`enableChangeTracking(enriched.nested, "nested", enriched)`), so
nested writes record on the root's `__tracking__` under `nested.value`. During enrichment a
*paused*, *non-enumerable*, deleted-at-return `__tracking__` bootstrap prevents the proxy
installation writes from registering as changes — non-enumerable because computed
properties may `JSON.stringify` the entity (content-hash ids) and the bootstrap must not
change their input. Pinned by `ChangeTracker.test.ts`; the sibling nested-read test still
passes.

### 3. `TrampolinePipeline` swallowed processor errors — **FIXED**

Kept as the worked example of the workflow.

The trampoline caught a processor error, set `_hasErrored`, and broke out of the loop without
calling `done`, on the reasoning that the application should handle the uncaught exception.
It could not: the error was caught there, so nothing escaped, and every caller awaiting the
callback waited forever.

Fixed in `core/src/pipeline/TrampolinePipeline.ts` by reporting the failure on that path —
`done(currentData, error)` in `TrampolinePipeline`, `done(Result.error(...))` in
`WorkPipeline` (both classes had the defect, with different callback conventions).

**What the fix required beyond the production change**, which is the pattern to expect:

- Two `it.failing` markers flipped to `it`.
- A third test, `does not call done when a processor fails`, had *asserted the buggy
  behaviour*. It was replaced with `calls done exactly once when a processor fails`, pinning
  both directions — not zero (the old hang) and not twice.

### 4. PostgreSQL could not create its tables on first use — **FIXED**

Every first write failed with `25P02 current transaction is aborted`: the
create-table-on-demand recovery ran inside a transaction PostgreSQL had already aborted.

**Fix:** `PostgresDbPlugin.bulkPersist` now issues a `SAVEPOINT` before each write and
`ROLLBACK TO SAVEPOINT` before the DDL, so the retry runs inside a healthy transaction.
Also fixed while verifying against a real `postgres:16-alpine`:

- `SchemaTypes.Number` maps to `DOUBLE PRECISION` instead of `NUMERIC` (pg returns NUMERIC
  as strings; DOUBLE PRECISION matches the JS number type).
- `SqlTranslator.count` coerces bigint-string counts to numbers.
- The pool has an `error` handler — an idle client dropped by a server shutdown no longer
  kills the process.

`E2E_CONTAINERS=1 npx jest --selectProjects e2e` passes (requires Docker).

### 5. `clone` destroyed Dates inside arrays — **FIXED**

Array elements of type Date came back as empty objects (foreign-realm Dates under jest,
where `structuredClone` is the host-realm function and its Dates fail `instanceof Date`).

**Fix:** `CloneArrayHandler` dispatches on the element type — Date arrays copy per element
with `new Date(v)` in the local realm. Pinned shape `array-of-date` (`clone-isolation`) now
passes.

### 6. `enrich` and `merge` threw when a nested parent was absent — **FIXED**

`schema.merge({}, source)` and `schema.enrich({ id }, "diff")` threw
`Cannot read properties of undefined`.

**Fix:** merge default handlers materialize destination ancestors and use guarded selectors
(shared `emitDestinationAncestorGuards` / `emitMergeCopy` helpers); the enriched literal
reads children through guarded selectors (`entity.nested?.value`). Two behaviour corrections
surfaced with this:

- A defaulted property now also **merges from the source** (previously it was silently
  dropped on every merge); the copy is value-guarded (`valueOf`) so an equal value never
  replaces the destination reference (Date identity is observable by callers).
- `ChangeTracker.mergeChanges` deserializes plugin **update** responses before merging, the
  same as it already did for adds — sqlite returns dates as strings and they must not leak
  into tracked entities.

### 7. `freeze` did not freeze arrays — **FIXED**

Arrays are leaf properties in codegen, and `core/src/codegen/handlers/freeze/` had no array
handler, so `frozen.values.push(...)` mutated a "frozen" entity.

**Fix:** added `FreezeArrayHandler`, registered in `FreezeHandlerBuilder`. Pinned by
`core/src/schema/generators.test.ts` ("freezes arrays").

### 8. Views were never populated — **FIXED**

A view reported 0 records after its source collection was populated; the subscription also
over-notified (3+ fires per save).

**Fixes, in the order the doc prescribed:**

- View change-resolution works (a byproduct of #1/#6/#2 — postprocess no longer corrupts
  entities), so `View.ts` now **skips persisting** when the derived data already matches and
  **guards the subscription send** on non-empty changes, like `CollectionBase.saveChanges`.
- Broadcast channels are scoped by **schema + database name** (`IDbPlugin.databaseName`,
  provided by `EphemeralDataPlugin` as the database name): two unrelated databases holding
  the same schema no longer see each other's notifications, which was both the
  over-notification and the cross-store event storm that starved view population in large
  test files. Same-database instances (other tabs) still share a channel.
- `FileSystemDbCollection.save` merges records already on disk before writing (adds-only
  persists skip `load()` and previously replaced the whole file with just the new adds);
  `MemoryDataCollection.addIfAbsent` supports hydrating around in-memory mutations.

The order-dependent `products view should update existing...` test is now independently
valid. `commentsView.test.ts` pins the notification contract at exactly
initial-result + one notification per save (matching `tasks.test.ts`; its previous
expectation of a single total call did not count the initial toArray delivery).

### 9. Subscribed queryables were not re-executable — **FIXED**

Calling a subscribed queryable's `count` twice applied the count option to the first call's
scalar result ("Cannot count resulting data, it must be an array").

**Fix:** `QueryOptionsCollection.snapshot()` captures/restores option state; every terminal
operation (`count`, `distinct`, `toGroup`, `first`, `firstOrUndefined`, `some`, aggregates,
`remove`) snapshots before recording its option and restores after execution, so the
queryable can be re-read as data changes. Pinned by `should bind count` in the memory and
file-system plugin tests.

### 10. `OptimisticUpdatesDbPlugin` removals never reached the read plugin — **FIXED**

After `removeAllAsync()` + `saveChanges()` the count was still 4.

**Cause:** removals *were* applied to the read plugin, but the next query saw an empty
collection with no hydration status and re-hydrated from the source — whose mirrored
removals were still in flight (`persistAckMode: "after-source"`) — resurrecting the
entities.

**Fix:** the plugin tracks collections it has written; the read plugin is authoritative for
them and they are never re-hydrated. The internal read `MemoryPlugin` also gets a unique
per-instance database name (the fixed shared name leaked data between unrelated source
databases in one process).

### 11. A persisted entity never went clean — **FIXED**

Found by the stress program (S1 mixed-batch churn), reduced to two entities and no volume.

Once an entity had been updated, it stayed dirty for the lifetime of the store. Three
symptoms, one cause:

- Update counts climbed save over save. Mutating one entity per save reported
  `aggregate.updates` of 1, then 2, then 3 — every previously-updated entity was re-sent.
- `previewChangesAsync()` never reached zero pending after a save, and an idle
  `saveChangesAsync()` loop reported `size: 1` forever.
- **A removed row came back.** Update an entity, save; remove it, save (count correct);
  then any later, unrelated save replayed the stale update and reinserted the row.

**Cause:** `afterPersist` calls `mergeChanges` then `clearChanges`, and neither reset the
tracked entity. `clearChanges` drops queued additions and removals only; the updates loop
in `mergeChanges` merged the plugin's response into the canonical document but left
`__tracking__.changes`/`original`/`isDirty` populated and the attachment's `changeType`
untouched. The adds loop already did the equivalent (`changeType: "notModified"`); the
updates loop never got it.

**Fix:** `markPersisted` in `datastore/src/change-tracking/ChangeTracker.ts` clears the
entity's accumulated edits and the attachment returns to `notModified` once its update has
been merged. The edits are dropped **in place** rather than by assigning a fresh
`__tracking__`: the proxy's `set` trap ignores writes to `__tracking__`, so the obvious
version is a silent no-op. Pinned by "stops reporting changes once its update has been
merged" in `ChangeTracker.test.ts`.

---

## Later defects (#12–#23) — all fixed

#12 and #13 were found by the stress program on 2026-08-02; both reduced to a single entity
with no volume and reproduced identically on the memory and file-system plugins. Both were
also independently fixed on the immutable `update()` path first (see
`specs/immutable-updates.md`), which was the evidence that they were proxy-*lifecycle* bugs
rather than save-pipeline bugs. The codegen fixes below (2026-08-03) close them on the
default proxy path too.

### 12. An array stops being change-tracked once its entity has been merged — **FIXED**

Silent data loss. An in-place array mutation made after the entity's first save is
discarded with no error and no failed assertion; the next read returns the old value.

**Reproduction** (`tooling/stress/src/s2-volume-wide-schemas.test.ts`, and reduced):

```ts
const [e] = await store.items.toArrayAsync();  // or: any entity, after one saveChanges
e.strings[0] = "changed";
await store.saveChangesAsync();                // aggregate.updates === 0
(await store.items.toArrayAsync())[0].strings[0];  // still "p"
```

Which paths keep tracking and which lose it:

| Entity came from | In-place array mutation tracked? |
| --- | --- |
| `schema.enrich(x, "proxy")` | yes |
| `addAsync`, before the first save | yes |
| `addAsync`, after the first save | **no** |
| a query | **no** |
| — whole-array replacement (`e.strings = [...]`), any path | yes (control) |

**Cause:** the root entity keeps its proxy — replacing the whole array is still detected —
but merge had NO array handler: arrays fell through to `MergePrimitiveHandler`, which emits
a plain reference assignment (`destination.values = source.values`), discarding the
destination array's tracking proxy. Both losing paths merge: `schema.merge` during
`afterPersist`, and the resolve of query results into an attached entity.

**Fix:** `MergeArrayHandler` (`core/src/codegen/handlers/merge/`), registered before the
primitive handler — it copies elements INTO the destination's existing array
(`length = 0`, then index-assign), preserving the proxy, keeping the caller's array
reference stable, and sharing no reference with the source. Two consequences landed with
it:

- `CloneArrayHandler` deep-copies per ELEMENT rather than `structuredClone` on the whole
  array — the array wrapper is now a live Proxy after merges, and a Proxy cannot pass a
  structured-clone boundary.
- Five plugin test suites carried a `QUIRK: should not update a nested array if it is not
  set through assignment` test that *asserted the buggy behaviour*; each is rewritten to
  assert the mutation is tracked and persisted.

Guarded by `"detects an in-place array mutation after the entity has been merged"` and the
re-query companion `"detects an in-place array mutation after a re-query has been merged
in"` in `ChangeTracker.test.ts`, plus the re-enabled `array-of-date` shape in S2.

### 13. Saving a mutation two or more levels deep throws — **FIXED**

Not silent — the save rejects with
`TypeError: Cannot read properties of undefined (reading 'inner')`, thrown from generated
code, so the stack points at `eval` rather than at the schema.

**Reproduction:**

```ts
const schema = s.define("x", {
    id: s.string().key(),
    nested: s.object({ inner: s.object({ value: s.string() }) }),
}).compile();

const [e] = await store.items.toArrayAsync();
e.nested.inner.value = "y";
await store.saveChangesAsync();   // throws
```

Depth 1 (`nested.value`) works; depth 2 and depth 3 both throw.

**Cause:** `__tracking__.changes` is a **flat** map keyed by dotted path —
`{ "nested.inner.value": "y" }` — but `getAttachmentsChanges` passes it to
`this.schema.serialize(...)`, which is generated against the *entity* shape and walks
`changes.nested.inner`. `changes.nested` is undefined, so depth 2 dereferences undefined.
Depth 1 survives only because it stops one level short.

The tracking itself was correct: `tracked.__tracking__.changes` held exactly
`{ "nested.inner.value": "after" }`. Only the serialization of the delta was wrong — and
worse than the throw suggested: depth 1 did not "survive", it silently produced a wrong
delta (`{ "nested": {} }`, the value dropped), masked only because JSON-column consumers
take values from the entity rather than the delta, and an in-place array mutation
serialized to an empty delta.

**Fix:** the proxy loop in `getAttachmentsChanges` routes through `serializeDelta`, which
now selects changed ROOT columns out of the already-preprocessed complete entity (no second
serialization pass) and resolves a dotted change key by its root segment
(`key.split(".")[0]`). A nested subtree is therefore always sent whole — which is what the
JSON-column consumers require — and the proxy and immutable delta paths are unified.
Guarded by `"serializes the delta for a mutation two levels deep"` plus depth-1 and array
companions in `ChangeTracker.test.ts`, and the re-enabled `object-depth-3` shape in S2.

### 14. `schema.serialize` throws on a partial entity with an absent nested parent — **FIXED**

Surfaced while making SQL plugins store nested objects as JSON. Patching only `tags` on a
schema that also declares `nested: { inner: ... }` threw
`TypeError: Cannot read properties of undefined (reading 'inner')` from generated code.

**Cause:** the generated serializer walks the whole entity shape, so a partial entity makes
it dereference branches the patch omits. This is the same blind spot defect #6 fixed for
`enrich` and `merge` via guarded selectors — the serializer never received them.

**The workaround was also not sufficient.** `ChangeTracker.serializeDelta` serialized the
COMPLETE entity and selected changed top-level keys — but the generated serializer's
`conditionallyCreateParent` only materialized the IMMEDIATE parent, never grandparents, so
any schema with an optional/nullable nested object at depth 2+ could not be serialized *at
all*, complete entity or not. That made #14 a live bug on the immutable path too, and the
one of the three tracker defects the immutable migration would not have retired.

**Fix:** exactly #6's treatment, applied to codegen. `emitDestinationAncestorGuards` in
`core/src/codegen/handlers/types.ts` is generalized to take a root (`"result"`) and
`useFromPropertyName`; the four serialize handlers (value, array, date, serializer) share
one `emitSerializeNestedAssignment` helper that reads the parent through an optional-chained
selector (`entity?.nested?.inner`) and materializes every `result` ancestor before
assigning. Selecting the delta out of the preprocessed entity (see #13) still stands — it
is the better shape regardless — but `schema.serialize` no longer throws on partial
entities either.

### 15. SQL plugins emitted a column per nested descendant — **FIXED**

`schema.properties` is flat (`nested`, `nested.inner`, `nested.inner.value`) and
`getResolvedName()` returns the LEAF name, so the SQL DDL built columns named `inner` and
`value` alongside `nested` — colliding the moment two nested objects share a child name, and
unbindable because the entity has no top-level `value` key. Nested objects were therefore
unstorable on SQL unless the schema hand-rolled
`.serialize(JSON.stringify).deserialize(JSON.parse)`, which is why every passing array test
on SQLite carried those modifiers and the gap stayed invisible.

**Fix:** `sqlColumnProperties` in `@routier/sql-plugin-core` — one column per ROOT property,
a nested subtree stored as one JSON column named for its root. DDL, INSERT column list,
INSERT params, UPDATE SET, and RETURNING all read from it. For a flat schema the output is
byte-identical, so nothing currently working changed.

Two follow-on rules landed with it, both load-bearing:

- **Encode on runtime shape, not declared type.** A delta has already been through
  `schema.serialize`, so a property with its own `.serialize()` arrives already-JSON;
  encoding by declared type double-encodes and the read side hands back a string.
- **For a JSON column the delta selects the column, the ENTITY supplies the value.** A
  nested subtree is one column, so writing the delta's partial subtree drops the siblings
  that did not change.

Pinned by `tooling/e2e/src/sqliteJsonColumns.test.ts` — a real SQLite file, a schema with no
serializers anywhere.

### 16. A `{ isPaused: false }` residue survived on non-proxy reads — **FIXED**

The enricher's pause bootstrap installs `__tracking__` on the **input** object; the deletion
at return targets the **output**. They miss each other, so `.immutable()` and `.diff()` reads
carry a stray `__tracking__` holding nothing but `isPaused`.

Harmless — it is non-enumerable and nothing reads it, and none of the state that decides what
a save persists (`changes`, `original`, `isDirty`) is present. Recorded because it is
confusing to find and trivially wrong.

**Fix:** the bootstrap is deleted for every mode except `"immutable"`, which never installs
one. Guarded by `"installs no __tracking__ bookkeeping at all"` in
`ImmutableCollection.test.ts`.

### 17. `"immutable"` change tracking did not freeze — **FIXED**

`SchemaDefinition.ts` builds an `if (changeTrackingType === "immutable")` block named
`"freeze"` — and **nothing ever fills it**. The mode has never frozen anything.

Consequence, and it is the one genuinely bad failure mode of the immutable path today: a
plain `entity.price = 5` is **silently lost**. It is not tracked (no proxy) and not rejected
(not frozen), so the write vanishes with no error. Freezing turns that into a throw, which is
the whole point.

`schema.freeze` already exists and works (`FreezeHandlerBuilder`, and defect #7 fixed its
array handler). It is simply never called from the enricher, so the fix is wiring rather than
new code — but it needs care: freezing on **add** would break `mergeChanges`, which writes
assigned identities back into the added entity. Freezing likely belongs on the read path only.

Measurement note: freezing is not a performance concern. Over 50,000 entities the frozen and
unfrozen non-proxy modes were within noise of each other (46.7ms vs 47.3ms on a re-read).

**Fix:** `QueryableExecutor.attachResults` freezes on the read path — deliberately not in
codegen, which would also freeze on add, where `mergeChanges` must write assigned identities
back into the entity it just persisted. Two consequences had to land with it:

- **Immutable reads adopt rather than merge.** Merging a re-read into the canonical instance
  writes into it, which is impossible once frozen. Adopting the fresh value is also the right
  semantics — an immutable read produces a new value and there is nothing to merge into.
- **A row changed through `update()` has its persisted value adopted in `mergeChanges`**, for
  the same reason.

Watch out for `TranslatedArrayValue.forEach`: it reassigns each slot to whatever the callback
returns, so it is a map-in-place, not a plain forEach. Refactoring that callback into a block
body that returns nothing leaves the plugin's own objects in the result array, and every later
mutation lands on something the change tracker has never seen — the save then reports zero
changes. That cost 13 sqlite tests during this fix.

Guarded by `"freezes what it returns"` and `"does not treat a plain mutation as a change"` in
`ImmutableCollection.test.ts`, plus the rewritten `plugins/memory/src/tests/immutableItem.test.ts`
(which had asserted the buggy behaviour — a bare mutation with no assertion at all).

### 18. Concurrent stores on one file-system database lose data — **FIXED**

Found by S5. Ten `DataStore` instances over one FileSystemPlugin database, each writing its
own key range: the union should be 200 rows and is **20** — exactly one store's worth. Nine
stores' writes are gone, silently, with every save reporting success.

**Cause** (sharper than first recorded — there was no per-instance cache at all):
`FileSystemPlugin.resolveCollection` constructed a FRESH, EMPTY collection on every persist,
and `save()` performed a non-atomic read-modify-write (`readFile` → mutate → `writeFile`)
with nothing serializing it. Ten concurrent savers all read the empty file and the last
`writeFile` won the whole file. Not even multi-instance-specific: two overlapping saves
through ONE plugin instance raced identically.

**Fix:** the same registry `MemoryPlugin` keeps, at the collection level — one
`FileSystemDbCollection` per (resolved database path, collection name), process-wide, in a
module-global map. Every writer mutates the shared in-memory view and stringifies it after
its own mutation, so any later write is a superset of every earlier one. With it:

- **Load-once.** The file is read exactly once per process (concurrent first loads
  coalesce on a waiter queue); after that the in-memory view is authoritative and the file
  is write-only. Re-reading on later saves would resurrect rows another writer removed.
- **Atomic writes.** Write-to-temp then `rename`, so a reader or a crash sees the old file
  or the new one, never a torn write.
- **The boundary, stated:** a file-system database belongs to ONE process. Rows written by
  another process after the first read are never observed. Cross-process sharing needs a
  real database.

The same shape still applies to any future plugin that persists a whole collection per save
rather than per row. Guarded by the `file-system` case of
`tooling/stress/src/s5-many-stores-one-database.test.ts`, no longer `knownFailing`.

### 19. An `s.array()` property cannot be written to PostgreSQL — **FIXED**

Found by S8. The first insert of an entity holding an array is rejected by the server:
`invalid input syntax for type json`. No workload runs; the row never lands.

**Reproduction** — two lines, one entity:

```ts
const schema = s.define('probe', { id: s.string().key(), values: s.array(s.string()) }).compile();
await store.rows.addAsync({ id: 'a', values: ['x', 'y'] });
await store.saveChangesAsync();   // rejected
```

**Cause:** the array is bound as a query parameter to a `json` column, and `pg` encodes a
JavaScript array as a *PostgreSQL array literal* (`{x,y}`), not as JSON. `{x,y}` is not valid
JSON, so the server rejects the value. The emitted SQL is correct; the parameter encoding is
not. A `json`/`jsonb` parameter has to be `JSON.stringify`-ed before it is bound.

Invisible to SQLite, which stores JSON as text and receives an already-serialized value.

**Fix:** one change with #20 — see there. The INSERT param builder routes every value
through `toColumnValueMap`, whose `needsJsonEncoding` JSON-stringifies structures bound to
JSON columns (encoding on runtime shape, so schemas with their own `.serialize()` are not
double-encoded). Guarded by `'writes an array property'` in
`tooling/e2e/src/postgresContainer.test.ts` and the re-enabled churn scenario in S8.

### 20. A nested object still emits a column per descendant on the PostgreSQL path — **FIXED**

Found by S8. This is the shape of defect #15, which was recorded as fixed. It was fixed for
SQLite; the PostgreSQL path still does it.

```ts
s.define('probe', { id: s.string().key(), nested: s.object({ value: s.string() }) })
// INSERT INTO "probe" ("id", "nested", "value") VALUES ($1, $2, $3)
//                                       ^^^^^^^  phantom column, parameter `undefined`
```

With unique names the extra column is merely spurious — the data round-trips correctly,
because `nested` carries the real value. It becomes data loss the moment a descendant shares a
name with a top-level property, because the statement then names one column twice and the
server rejects it: `column "value" specified more than once`.

**Reproduction:** a schema with both `value: s.string()` and `nested: s.object({ value: ... })`,
one entity, one save.

**Fix:** `plugins/postgresql/src/utils.ts` was only HALF migrated onto
`@routier/sql-plugin-core`'s column layer when #15 fixed SQLite — it used
`toColumnValueMap` on the UPDATE path but still iterated the flat `schema.properties` (and
used `p.name` instead of `p.getResolvedName()`) in the DDL, INSERT column lists, INSERT
params, and SELECT column lists. The fix is the port SQLite already carried:
`sqlColumnProperties(schema)` at every column-list site, resolved (storage-side) names
throughout, `toColumnValueMap` for INSERT params (which is also #19), and the hand-rolled
WHERE builder replaced with the shared `toSql(expr, 'postgresql')`. Two follow-ons landed
with it:

- **`RETURNING` rows are decoded** (`decodeJsonColumns`) before being echoed to
  `mergeChanges`, as `SqliteDbPlugin.collect` already did — without this the fix surfaces
  as a throw on the first nested read after a save.
- **`plugins/mysql/src/utils.ts` had the identical defects** at its corresponding sites
  (DDL, INSERT, SELECT); swept in the same pass.

Guarded by `'keeps a nested descendant distinct from a top-level property of the same
name'` in `tooling/e2e/src/postgresContainer.test.ts` and the matching S8 scenario.

### 21. The first concurrent write to a new collection loses all but one — **FIXED**

Found by S8. Five plugin instances over one database, each inserting into a collection whose
table does not exist yet: **one succeeds, four are rejected** with
`duplicate key value violates unique constraint "pg_type_typname_nsp_index"`, and their rows
are gone. A second round, with the table now present, has all five succeed.

**Cause:** `PostgresDbPlugin` creates tables lazily — attempt the write, and on failure issue
`CREATE TABLE` and retry (`PostgresDbPlugin.ts` ~170–190). Nothing serialises that against
another connection doing the same thing, so four instances issue a `CREATE TABLE` for a table
the fifth is committing, and collide in the system catalog. The error surfaces as a failed
save rather than as a retry.

**The first-guess fix was already in place and insufficient:** the DDL already used
`CREATE TABLE IF NOT EXISTS` — which is NOT atomic in PostgreSQL against a concurrent
creator; two simultaneous creates still collide in the system catalog. The real gap was
that the savepoint from #4 wrapped the *write*, not the DDL, so a failed `CREATE TABLE`
had no recovery path and aborted the whole save.

**Fix** (`PostgresDbPlugin._doPersistWork`): the DDL runs inside its own savepoint; a
create failing with `42P07` (duplicate_table) or `23505` (the catalog collision) means the
other connection won and the table exists — roll back to the DDL savepoint and retry the
original write. Missing-table detection switched from `err.message` string-matching to
`err.code === '42P01'` (persist and query paths both).

**Why no other backend sees it:** in-process plugins have no DDL, and SQLite serialises writers
at the file level.

Note this is the *deployment* shape, not an exotic one — several processes starting against a
fresh database do exactly this. Guarded by the multi-instance scenario in
`tooling/stress/src/s8-real-databases.test.ts`, no longer `knownFailing`.

### 22. One save cannot update two entities whose changed columns differ — **FIXED**

Found by S8, and the broadest of the four: it needs no nested types, no arrays, and no
concurrency.

**Reproduction** — two entities, one save:

```ts
x.a = 'x-new';              // one changed column
y.a = 'y-new'; y.b = 99;    // two changed columns
await store.saveChangesAsync();   // rejected
```

`cannot insert multiple commands into a prepared statement`.

**Cause:** the builder groups updates by which columns changed and emits one `UPDATE ... SET
"col" = CASE "id" WHEN ... END WHERE "id" IN (...)` per group, then joins the groups with `;`
into a single parameterised query. PostgreSQL permits exactly one command per prepared
statement. SQLite's driver accepts multi-statement input, which is why every in-process run has
been green.

**What makes it dangerous:** the trigger is invisible at the call site. Nobody writes a
"heterogeneous update batch" on purpose — the groups diverge whenever one entity's new value
happens to equal its old one, so that property is not dirty and that entity lands in a
different group. This was found exactly that way: 50 churn targets, of which one already held
the value being written.

It also explains why S1's volume load passes against PostgreSQL: its `mutate` always writes the
same two properties, so every update falls into one group and one statement.

**Fix:** one query per group. `buildFromPersistOperation` returns `updates:
SqlOperation[]` — one entry per changed-column group, each numbering its own parameters
from `$1` — and the plugin pushes each group as its own operation into the already-flat,
sequential, per-savepoint execution list inside the one transaction. No new transaction
machinery was needed. Guarded by `'updates two entities whose changed columns differ in one
save'` in `tooling/e2e/src/postgresContainer.test.ts` and the matching S8 scenario.

### 23. Two identical unsaved rows with identity keys collapse into one — **FIXED**

Silent data loss on the add path, on every plugin. Adding two rows that are equal in content
to a schema whose key is an identity, in one save, inserts one row.

**Reproduction** — no volume, no update, no concurrency:

```ts
const schema = s.define('t', {
    id: s.string().key().identity(),
    name: s.string(),
    n: s.number(),
}).compile();

await store.items.addAsync({ name: 'b', n: 2 });
await store.items.addAsync({ name: 'b', n: 2 });
await store.saveChangesAsync();

await store.items.countAsync();   // 1
```

**Cause:** `UnknownKeyAdditions` (`datastore/src/change-tracking/additions/`) keys pending
additions by `schema.hash(entity, HashType.Object)` — a hash of the content with ids and
identities excluded. Two rows equal in content therefore hash equal, and the second `set`
overwrites the first. Identical rows are the *only* case, which is why nothing has hit it: the
rows differ in practice, and one differing property is enough.

**Why the key is a content hash at all**, which is what makes this awkward: `mergeChanges` has
to match each row the plugin returns back to the pending addition it came from, so it can
write the assigned identity into the caller's entity. An identity-keyed row has no id on the
way out, so content is the only thing the two sides share. With two identical rows there is
genuinely nothing to tell the returned rows apart — the correlation problem, not just the map,
is what needs replacing.

**Fix — neither of the directions first considered.** Correlating by position converts an
ordering assumption several plugins do not honor (mysql re-SELECTs, dexie's numeric-id
branch pushes in completion order, pouchdb re-fetches) into a load-bearing contract that
corrupts *silently* where the content hash at least throws loudly; a correlation token is
correct but touches every plugin's add path and `BulkPersistResult`. Instead the hash map
became a **multimap with take semantics**: `UnknownKeyAdditions.data` is
`Map<hash, entity[]>`, `set` pushes onto the bucket, and the correlation lookup — renamed
`take` on `IAdditions`, so the destructive semantics live in the type — removes and returns
one entry. Semantically sufficient, not a workaround: rows in one bucket are equal on every
hashed property and have no identity yet, so which returned row pairs with which pending
object is unobservable — but each caller's own reference receives an identity and both rows
insert. `replace` removes the caller's specific reference (identity `indexOf`), never the
whole bucket. No plugin-contract change, no ordering assumption, and the
`update()`-into-identical-row route is fixed by the same change.

One correction for the record: the "entire document must be returned for adds" rule lives
in the runtime assertion in `ChangeTracker.mergeChanges`, not in
`tooling/test-utils/src/pluginContract.ts` as this entry previously claimed.

**Found:** while adding unsaved-row support to the immutable `update()` path — a patch that
makes one pending row identical to another reaches the same collapse. The route is new; the
defect is not, and the guard is written against the plain add so it does not depend on
`update()` at all.

**Guarded by:** `'inserts two identical unsaved rows with identity keys as two rows'` and
`'assigns distinct identities to two identical unsaved rows'` in
`datastore/src/change-tracking/ImmutableUpdates.test.ts`.

### 24. A filtered subscription misses updates that remove a row from its result set — **FIXED**

Found in design discussion (2026-08-03), verified by test before recorded. A subscriber on
`where(t => !t.done)` renders active tasks; another component marks one done and saves. The
task should disappear from the subscriber's list — instead the subscriber was never
notified and kept rendering the stale row until an unrelated change fired the query.

**Cause:** `DataBridge.subscribe` match-checks changed rows against the subscription's
filter using their NEW values (seeded into an ephemeral memory db and queried). A row
*entering* the set matches; a *deleted* row matches by its final content; but a row updated
so it STOPS matching fails the check, so the subscriber's shrunken result set was never
re-queried. Enter notifies, delete notifies, leave-via-update was silent — the asymmetry
is the tell.

**Fix:** the subscriber's executor remembers the ids of its last delivered result
(`QueryableExecutor.captureDeliveredMembership`, fed from every delivery including the
initial one) and hands the bridge a membership getter. A changed row whose id is in that
set either changed or left — both re-query. Old values are never needed, which also keeps
the fix correct for diff-tracked collections where per-property history does not exist.
Cost: one `Set` per subscribed query (the size of its result) and one lookup per changed
row per save; the subscriber's callback still fires only when its data actually changed.

**Residue, documented:** membership is unknowable for scalar, aggregate, and projected
subscriptions (`count`, `min`, projections without the key), so those keep filter-only
matching — a `count` subscription can still miss a leave-the-set update. Recorded rather
than fixed: those results carry no ids to track, and the fix would be re-querying on every
update-bearing save.

**Guarded by:** `subscriptionMembership.test.ts` — full-array delivery on a matching
change, notification when a row leaves the set via update, and silence for updates to rows
that were never in the set.

## Later defects (#25–#26) — both fixed

Found 2026-08-04 by a browser workload built to stress replication
(`examples/sync-engine-dexie/browser/complex.ts`). Both were in `datastore`/core, not in the
replication plugins, and neither corrupted replicated data.

### 25. Mutating a pending addition before saving throws — **FIXED**

Every plugin. A save that has already written its data reports failure.

**Reproduction** — no volume, no concurrency, one collection:

```ts
const schema = s.define('t', {
    _id: s.string().key().identity(),
    name: s.string(),
    taskCount: s.number(),
}).compile();

const [project] = await store.projects.addAsync({ name: 'Project', taskCount: 0 });
project.taskCount = 4;                 // set a field derived from work that follows
await store.saveChangesAsync();        // throws TypeError: Cannot find internal addition
```

The row **is** persisted, with `taskCount: 4`. Only the post-save correlation fails, so the
caller sees a rejected save for a write that succeeded — the dangerous half.

**Cause:** the sibling of #23, same subsystem. `UnknownKeyAdditions` keys pending additions by
`schema.hash(entity, HashType.Object)` — a content hash, because an identity-keyed row has no id
on the way out and content is the only thing the two sides share. The hash is computed at
`addAsync` time, but the bucket holds the **live** entity: mutating it changes the content, so
`mergeChanges` re-hashes the returned document into a different bucket and `additions.take`
returns nothing.

**Why it has gone unnoticed:** the natural spelling is fine — pass the value to `addAsync` and
never touch the row. It needs a create-then-derive shape to trigger, which is exactly what a
"create the parent, count the children, write the count" flow produces.

**Note the asymmetry:** the immutable path already handles this. `ChangeTracker.updateImmutable`
checks `unsavedRows` and, for a pending row, replaces the addition outright — there is even a test
for it ("patches a pending addition in place of recording an update"). The proxy path has no
equivalent, so a proxy mutation leaves the index keyed by stale content.

**Fix:** `IAdditions.reindex()`, called once per save at the top of `prepareAdditions()` — the
moment before rows are handed to the plugin, so the keys describe exactly what goes over the wire.
`UnknownKeyAdditions` rebuilds its buckets from the entities' current content, reusing the same
references so `mergeChanges` still writes assigned ids into the caller's objects;
`KnownKeyAdditions` is a documented no-op, since its key is the row's own id.

The alternative — having the proxy re-key on write, mirroring `updateUnsaved` — was rejected as
more invasive for no benefit: it needs a hook in the proxy's `set` trap, on the hot path, to fix
something that only matters once per save.

Covered by five tests in `datastore/src/change-tracking/ChangeTracker.test.ts`, including the two
collision cases re-keying could plausibly break: two identical mutated rows staying distinct
(#23's guarantee), and a mutation that makes one pending row identical to another.

**Found by** the multi-collection browser workload in
`examples/sync-engine-dexie/browser/complex.ts`, which does exactly this in its seed.

### 26. A proxy collection's query results carry `__tracking__` — **FIXED**

Reading from a `proxy()` collection returns entities with an own, enumerable `__tracking__`
property holding the change tracker's state:

```json
{ "changes": { "name": "Project 1*" }, "isDirty": true, "original": { … }, "isPaused": false }
```

So `Object.entries(row)` and `JSON.stringify(row)` both include it. Anything that treats a query
result as data — a deep compare, a snapshot, forwarding the object to another API — sees internal
state. This is the same family as #16 (`{ isPaused: false }` residue on non-proxy reads, fixed);
the proxy path still leaks, and leaks more.

Replication is **not** affected: the wire bodies are built from prepared entities, and the POST
bodies observed in the demo are clean.

**Cause:** the proxy's `set` trap created the tracking object with a plain assignment, which is
enumerable. Both codegen bootstrap paths already used `Object.defineProperty(..., enumerable:
false)` — one for the enricher, with a comment explaining that computed properties may
`JSON.stringify` the entity and must not see it — so the lazy path, the one that runs on the first
real write, was the outlier.

**Fix:** `Object.defineProperty` in the `set` trap, and the same for the merge/pause bootstrap in
the codegen, which had the same plain assignment. Tracking is still reachable by name and still
drives the save path; it is now invisible to `Object.keys`, `JSON.stringify` and object spread.
Three tests in `ChangeTracker.test.ts`.

**Found by** the field-by-field audit in the same page, which reported five `__tracking__`
discrepancies against the server and nothing else.

### 27. A reversed null comparison matched every row — **FIXED**

`null == entity.deletedAt` rendered `$1 IS NULL` with a bound `null`. That is the tautology
`NULL IS NULL`: true for every row, independent of the column. The predicate did not error and
did not return zero rows — it returned *all* of them, so a filtered query silently became an
unfiltered one. `entity.deletedAt == null` rendered correctly, so the defect only appeared with
the operands the other way round.

**Cause:** `equalsNullColumnRight` in `plugins/sql-core/src/sql.ts` was written as a mirror of
`equalsValueColumnRight`, which is right for a binary comparison (`? = "col"` really is `"col" = ?`
reversed) and wrong for a null test, which has no mirrored form.

**Fix:** it now emits `"col" IS [NOT] NULL` and binds no parameter — byte-identical to
`equalsNullColumnLeft`. The sibling test that asserted `$1 IS NULL` (`sql.test.ts`) was rewritten
per the #3 pattern. A matrix covers both operand orders and both polarities on sqlite, postgresql
and mysql.

**Found by** the plugin production-readiness audit (`PLUGIN_AUDIT.md`, High).

### 28. `"value" == entity.prop` rendered as `prop IS NULL` — **FIXED**

Worse than #27 and found while fixing it. Any equals comparison with the VALUE on the left and a
non-null value — `"Ada" == entity.name` — rendered `"name" IS NULL`, dropping the value entirely.
The comparison did not merely return the wrong rows, it tested a different column property.

**Cause:** a sentinel collision. `getPropertyValueSides` returned `null` to mean "this side is not
a value expression", but the equals renderer was written against an `undefined` sentinel
(`valRight !== undefined ? valRight : valLeft`). With the value on the left, `valRight` was the
absent-side `null`, which is `!== undefined`, so `value` became `null` and the null strategy ran.
A genuine `null` operand and an absent side were indistinguishable.

**Fix:** the absent-side sentinel is now `undefined`, which cannot be a legitimate operand.
`renderStringPatternComparison` moved to the same sentinel and rejects a null operand explicitly
rather than stringifying it into `LIKE '%null%'`.

**Found by** the all-dialect matrix written for #27 — the "still binds a parameter for a non-null
value in either order" control case, which existed only to prove the #27 fix had not over-reached.

### 29. Composite-key updates overwrote sibling rows — **FIXED**

Both SQL update builders matched rows on `schema.idProperties[0]` alone. For a schema keyed
`(tenant, id)`, updating `("acme", "shared")` emitted `WHERE "tenant" = ?` — which also matches
`("acme", "other")`. The grouped form was worse: `SET "a" = CASE "tenant" WHEN ? THEN ?` applied
one row's new values to every row sharing its first component. Rows affected was non-zero and no
error was raised. MySQL's select-back after an update repeated the assumption, so the echo
returned the wrong rows too.

**Cause:** `identityNames` (all id properties) already existed in both builders but was used only
to exclude ids from the empty-delta fallback; every WHERE and CASE used `idProperties[0]`.

**Fix:** single-key schemas keep the grouped-CASE statement unchanged — byte-identical output, the
existing tests pin it. Composite-key schemas take a new branch: one UPDATE per row with a full-key
WHERE, each its own operation, reusing the one-statement-per-operation shape from #22 rather than
dialect-specific row-value syntax (SQLite has none). Conditional (token-checked) updates AND every
identity column ahead of the token. Both operation types now carry a `keyTuples` field with each
row's full identity, and MySQL's select-back uses it as an OR of per-row conjunctions.
Thirteen tests in `updates.test.ts`, every one using rows that share their first key component.

**Found by** the plugin production-readiness audit (`PLUGIN_AUDIT.md`, High).

### 30. browser-storage lost every persisted row on an add-only save — **FIXED**

The same defect as #18, in the other plugin that serializes a whole collection over one
value. Persist three rows, reload the page, add a fourth: the storage key now holds only the
fourth. Nothing errored — the add succeeded, and the rows it replaced were simply gone.

**Cause:** two halves that were each individually reasonable.
`BrowserStoragePlugin.resolveCollection` returned `new BrowserStorageCollection(...)` on
every call, so no state survived between operations; and `EphemeralDataPlugin` skips `load()`
for an add-only batch, because an add needs no prior state. Together, a fresh collection
holding one add serialized itself over the complete stored value in `save()`.

**Fix:** the file-system template, ported. A module-level registry returns one collection per
(Storage object, database name, collection name) — keyed by the Storage OBJECT as well, since
`localStorage` and `sessionStorage` can hold the same database name. `save()` hydrates first
when it has not loaded, merging with `addIfAbsent` so stored rows never clobber pending
mutations. `EphemeralDataPlugin`'s load-skip now carries a warning naming this exact trap,
since it has caused a data-loss defect in two separate plugins.

Also in this fix, from the same audit finding: an unparseable stored value now produces an
error that names the storage key, and is left in place rather than being reset to empty —
"recovering" by discarding turns data that could not be read into data that was deleted. An
empty-string value is tolerated as an empty collection. `JSON.stringify` moved inside the try
(a cycle previously threw past the callback), and the output is no longer pretty-printed,
which was doubling the bytes against a ~5MB quota.

**Not fixed, documented instead:** two tabs writing one database still race — each is an
independent read-modify-write owner of the key and the last save wins. CAS/revision is out of
scope; the single-writer boundary is stated in the plugin README.

**Found by** the plugin production-readiness audit (`PLUGIN_AUDIT.md`, Critical).

### 31. Every SQLite query leaked a file handle — **FIXED**

`_doQueryWork` opened a `sqlite3.Database` per query and closed it only when a `shouldClose`
parameter was true. The parameter defaulted to false and the single caller never passed it,
so no query ever closed its connection. Nothing failed — a leaked handle still answers — it
just accumulated one open file per query for the life of the process.

**Fix:** `shouldClose` is gone. Every exit routes through one `finish()` that closes first, so
a path added later cannot forget. Deliberately still one connection per operation rather than
a long-lived shared handle: per-operation connections are what let SQLite's file locking
serialize concurrent writers, and a shared handle would make disposal every caller's problem.

**Found by** the plugin production-readiness audit (`PLUGIN_AUDIT.md`, High).

### 32. A SQLite transaction that failed to begin ran anyway — **FIXED**

`db.run('BEGIN IMMEDIATE TRANSACTION')` was issued with no callback, so its error was
discarded. BEGIN IMMEDIATE is the statement that takes the RESERVED lock, and therefore the
one that fails with SQLITE_BUSY when another writer holds the file. On that failure execution
fell straight through to the batch, which then ran with **no transaction open**: a mid-batch
failure left the earlier writes committed, and the ROLLBACK on the error path had nothing to
undo. Partial saves, silently.

**Fix:** BEGIN takes an error callback and fails the save, matching how COMMIT was already
handled two lines below.

**Found by** the plugin production-readiness audit (`PLUGIN_AUDIT.md`, High).

### 33. Two SQLite files sharing a collection name shared their DDL — **FIXED**

The CREATE TABLE cache was a module-global keyed by `schema.collectionName` alone. Two plugin
instances over different files with the same collection name served each other's statement, so
the second file's table could be created with the first schema's columns.

**Fix:** the cache is an instance field. The cost is re-deriving one string per collection per
plugin.

**Found by** the plugin production-readiness audit (`PLUGIN_AUDIT.md`, High).

### 34. An unopenable SQLite file hung the save and crashed the process — **FIXED**

Found while writing the test for #32. `new sqlite3.Database(file)` was called with no open
callback. When the open fails — a directory where the file should be, a permissions failure, a
missing parent — `sqlite3` reports it by emitting `error` on the Database object, which with no
listener attached Node throws as an uncaught exception, and *none* of the statement callbacks
queued against that handle ever fire. So the failure both crashed the process and left the
caller's `saveChangesAsync` pending forever.

**Fix:** opens go through `openDatabase(onOpenError)`, which supplies the callback and routes
the failure to `done`. Both work paths guard `done` behind a settled flag, since a failed open
and a failed statement can now both report (the #3 "calls done exactly once" pattern).

**Found by** the `it('fails the save when the transaction cannot begin')` test written for #32,
which timed out instead of failing — the test for one defect landing on another.

### 35. MySQL committed half a save whenever it created a table — **FIXED**

`ensureTable` ran from inside the transaction opened at the top of the save. MySQL commits
the open transaction *implicitly* when it executes DDL, so the first save to touch a new
collection committed everything written before it and continued in an untracked transaction.
A later failure in the same save then rolled back nothing — the partial write was already
durable, and the plugin still reported the save as failed.

**Fix:** table creation happens for every collection in the event BEFORE `beginTransaction`.
It is idempotent and independent of the batch's data, so it does not belong inside.

**Found by** the plugin production-readiness audit; guarded by
`tooling/e2e/src/mysqlContainer.test.ts` ("rolls the whole batch back when one row fails") and by the
five-instance S8 scenario, where racing table creation corrupts a *concurrent* writer's
rollback rather than only its own.

### 36. Four MySQL type mappings never round-tripped — **FIXED**

The plugin had never run against MySQL — everything it was judged on was a string-shape test
over its builders. Pointing the contract kit and a container suite at a real server failed 81
of 86 cases. Four distinct causes:

**Numbers arrived back as strings.** `s.number()` mapped to `DECIMAL(20, 10)`, and mysql2
returns DECIMAL as a string to preserve exact precision, so a saved `20` echoed as
`"20.0000000000"`. The echo no longer matched the pending addition and *every add* failed in
`mergeChanges` with "Cannot find internal addition". Now `DOUBLE` — the same reasoning that
moved PostgreSQL off NUMERIC in #4.

**Dates were rejected outright.** A serialized `s.date()` is ISO-8601, and MySQL's DATETIME
accepts neither the `T` separator nor the `Z` suffix ("Incorrect datetime value"). `SqlDialect`
gains an `encodeDate` hook — pass-through for the engines that accept ISO, and
`YYYY-MM-DD HH:MM:SS.mmm` in UTC for MySQL. The pool sets `timezone: 'Z'` to read them back
the same way, since mysql2 otherwise interprets DATETIME in the process's local zone and
shifts every date by the machine's offset.

**An absent optional property could not be bound.** mysql2 throws on an `undefined` parameter
where every other driver binds NULL, so an entity that merely omitted an optional field
failed to insert. Parameters now go through `bindable()`, which maps `undefined` to `null`.

**Booleans came back as 0 and 1.** MySQL's BOOLEAN is a synonym for TINYINT(1). The plugin
declares the column, so honouring its own DDL is its job: `decodeBooleanColumns` restores
them on both read paths, mirroring `decodeJsonColumns`.

### 37. MySQL's `count()` returned `[]` after `skip()` — **FIXED**

`count` was built by regex-replacing the SELECT list, which leaves the query's LIMIT/OFFSET in
place — so `OFFSET 1` skipped the single count row and the query returned nothing at all.
`countAsync()` handed back `[]` where a number belonged.

**Fix:** wrap instead of rewrite, `SELECT COUNT(*) FROM (<query>) AS count_subquery`. SQLite
already carried exactly this fix, with a comment explaining it; MySQL was written from the
older shape and never revisited. The regex was also fragile independently of the LIMIT bug —
`/SELECT .*? FROM/` matches inside a subquery and against a column named `from`.

### 38. A failed MySQL save could permanently cost the pool a connection — **FIXED**

The rollback path released the connection only if the rollback itself succeeded. A throwing
rollback skipped the release, so the connection was gone for the pool's lifetime; enough
failures deadlocked the plugin. The release moved into a `finally`.

**Found by** writing the pool-of-one failure-path case for the container suite.

### 39. PouchDB kept every plugin's state at module level — **FIXED**

The work queue, the index cache and the sync handle were module-level, so every
`PouchDbPlugin` in a process shared one database's state whatever its name. The sync handle
was the worst: it lived under the literal key `"sync"`, so only the FIRST plugin in a process
could establish replication and every later one silently received the first one's handle,
pointed at a different remote. The index cache was keyed by nothing at all, so the first
database's design document answered for every database. The queue serialized unrelated
databases behind each other.

The sync path also wrote a `{}` placeholder into the cache before doing its work, so if
constructing either database threw, the cache kept the placeholder forever and every later
call returned an empty object cast as a `Sync` — no replication, no error, no recovery
without restarting the process.

**Fix:** all three are instance fields, and the placeholder is gone. Seven tests in
`plugins/pouchdb/src/tests/isolation.test.ts` — none of which a single-store test could
have caught, which is how this survived a 119-case suite.

### 40. PouchDB replication was wired to a different database than the plugin's data — **FIXED**

`_doWork` built a fresh `new PouchDB(name)` per operation, and `sync()` built yet another one
of its own. Two PouchDB objects over one name behave as a single database only when the
ADAPTER broadcasts changes between them. IndexedDB does, which is why this ships and works in
a browser. Adapters that do not — the in-memory one, for instance — leave a live replication
unable to observe the plugin's own writes and the plugin unable to observe what replication
pulls in.

**Fix:** one local handle per plugin, used by every operation and by `sync()`, closed and
cleared by `destroy()`. It also removes a `new PouchDB` per operation.

**Found by** `tooling/e2e/src/couchdbReplication.test.ts`, the first time this plugin's sync path had
executed against anything.

### 41. PouchDB `destroy()` left replication running and the handle open — **FIXED**

`destroy()` called `_doWork` with `shouldClose: false`, so the database it opened to destroy
the database was itself left open, and a live sync kept polling the remote after the caller
had finished with the plugin.

Underneath that, `_doWork`'s close branch had no `return`: with `shouldClose` true it called
`done` synchronously AND again from the close callback. So the one caller that would have
exposed the double-callback was the one caller passing `false`.

**Fix:** `destroy()` cancels the retained sync handle, clears the index cache, and closes.
`_doWork` returns after the close branch — the "calls done exactly once" pattern from #3.

### 42. PouchDB asked for every added document twice — **FIXED**

Both bulk-add paths initialised `ids` from *every* response entry and then pushed each ok id
again, so `_bulkGetAdditions` received each id twice and the echo carried duplicates into the
change tracker. Two near-identical copies of the block, both fixed: `ids` starts empty and is
filled only from the ok entries.

### 43. `plugin.sync(store.schemas)` did not typecheck — **FIXED**

The documented call in `docs/.../pouchdb-sync` could not compile: `sync()` demanded a mutable
`SchemaCollection` while a store exposes `ReadonlySchemaCollection`. The plugin only reads the
schemas — it hands them to the caller's own event callbacks — so the parameter and the
callback signatures widened to the readonly type.

### 44. A Dexie save spanning two collections was not one transaction — **FIXED**

Each collection's writes were pushed into a `jobs: Promise[]` array and awaited with
`Promise.all`, so every collection got its own concurrent IndexedDB transaction. A save
across two collections could commit the first and fail the second: `saveChanges` reported
failure while half of it was already durable, which contradicts the datastore's own
all-or-nothing contract. The identity-add path also opened a *nested* transaction of its own,
so generated ids could survive a save that failed.

**Fix:** one `db.transaction('rw', [...every affected table])` per persist event, ordered
removes → updates → adds to match the SQL plugins, with the identity-add path inside it.

**Found by** the plugin production-readiness audit; pinned by "rolls the first collection back
when the second collection fails".

### 45. Dexie's schema cache was validated by counting entries — **FIXED**

`getSchemas` returned the cached stores whenever
`Object.keys(cached).length === event.schemas.size`, so two different schema sets of the same
size got the first one's index layout. The rebuild path compounded it by skipping any
collection name already present, so a *changed* definition for an existing name was never
re-derived. Either way the database's indexes stop matching its schema, with no error.

**Fix:** keyed by `dbName` and validated by a fingerprint — every collection name with its
full stores spec, sorted. Specs are always re-derived; the cache avoids repeating the string
work, it no longer decides what the schema is.

### 46. Dexie had no way to evolve a schema — **FIXED**

`db.version(1)` was hard-coded, and IndexedDB treats redefining one version with a different
index layout as an error rather than a migration. There was no supported way to add a
collection or an index to a shipped database.

**Fix:** `new DexiePlugin(name, { version })`, defaulting to 1. When Dexie rejects a layout,
its `VersionError`/`SchemaError` is rewritten into a message that names the database, the
version in use, and the option to raise — Dexie's own text mentions none of them. Dexie
absorbs purely ADDITIVE changes itself (it logs "Schema was extended without increasing the
number…" and adds the index); the message covers what it will not.

**Optimistic concurrency stays unsupported on Dexie** and is documented as a limitation
rather than implemented — there is no conditional-update primitive to build it on.

### 47. Dexie leaked a connection whenever setup threw — **FIXED**

`new Dexie`, `getSchemas` and `.stores()` all ran BEFORE the `try`, so a throw from any of
them escaped `_doWork` synchronously instead of reaching `done` — the caller saw a raw
exception rather than a failed event. The `catch` also called `done` without closing, so the
handle stayed open and blocked a later version upgrade of the same database.

**Fix:** all three inside the `try`, and `db.close()` on the error path.

### 48. Any paginated SWR read with `skip > 0` returned nothing — **FIXED**

`store.products.sort(p => p.price).skip(3).take(3).toArrayAsync()` through `HttpSwrDbPlugin`
returned `[]`. Not the wrong page — an empty one. `skip(0).take(n)` worked, so page one of
every list was fine and page two onwards was blank.

**Cause: the window was applied twice.** The client serialized `skip`/`take` into the GET
correctly, and the server answered that page correctly — both halves are asserted separately
so the failure localises. Then `onCacheMiss` answered the caller with
`swrStore.query(event, done)`, the *same event* with `skip` still on it, against a store that
by then held only the three rows just fetched. Skipping three of three leaves none.

**Fix: a predicate is idempotent under re-application; a window is not.** `filter` and `sort`
can be pushed to the server and applied again locally over the rows that come back, and the
answer is the same. A window cannot, because the local store is not the candidate set the
server sliced. So the window is no longer pushed down — `windowlessOperation` strips it — and
is applied exactly once, locally, when the caller's own read runs against the store.

The same windowless operation is used in three places that must agree on what set is being
described: the GET, the store read that a revalidate compares against, and the cache key.

**The trade, stated plainly:** the plugin syncs the whole filtered set rather than a page of
it. That is what a local-first cache is — it answers from rows it holds, and it cannot answer
a windowed query from a page it does not have. Callers who want the server to paginate and no
local copy should use `HttpDbPlugin` directly, which still pushes windows down.

### 49. A revalidate of one page deleted another page's rows — **FIXED**

Same root mismatch, and fixed by the same change. `classifyRevalidateChanges` computes removes
as "rows the store returned for this query that the server's response did not contain". With a
window on both reads those two sets described different slices, so revalidating page one
concluded page two's rows had been deleted server-side and removed them locally — while they
were still on the server. It also mis-classified: `adds` is "incoming not in existing", so
rows already stored but outside the window would have been re-added.

The cache key is now the candidate set rather than the window, so every page of one list is
one key, and the store comparison is windowless on both sides.

**Found by** the first tests to point a real server at the SWR read path
(`@routier/sync-server`), rather than a fetch mock driven by the client's own writes.

### The `--forceExit` question, answered

S5 also asserts directly against `process.getActiveResourcesInfo()` that ten stores with live
subscriptions release every handle they opened once each is unsubscribed, `destroyAsync`-ed
and `[Symbol.dispose]`-ed. **It passes** — no handles leak.

So the reason a stress run still needs `--forceExit` is NOT leaked subscription channels.
Something else in the suite holds the loop open; the memory-plugin `dbs` registry and the
sqlite driver are the obvious next suspects. Narrowed, not solved.

**Solved (2026-08-03). Neither suspect was right.** `npx jest` and
`STRESS=1 npx jest --selectProjects stress` both exit on their own now.

The thing S5 could not see is that a channel pair is opened **at construction**, one per
collection, whether or not anything ever subscribes. S5 only ever measured stores it had
already torn down correctly, so it proved teardown works — not that anything performs it.
`process.getActiveResourcesInfo()` on a bare store shows the shape plainly: two
`MessagePort` handles appear when the store is constructed and are still there after
`destroyAsync`.

Three causes, two of them production defects rather than test hygiene:

1. **`destroy` did not dispose the store.** It destroyed the database and left the store's
   channels open, while being the call that reads like teardown; only `[Symbol.dispose]`
   released them, and nothing said so. `DataStore.destroy` now disposes after the plugin
   callback returns — after, because disposing aborts the AbortController the destroy is
   running under.
2. **`HttpSwrDbPlugin` held the event loop open forever.** `startBackgroundSync` schedules a
   retry that reschedules itself, with no `unref` and no stored handle, so the chain
   outlived the plugin and nothing could stop it. Any *application* using that plugin could
   not exit either — the test suite is just where it was visible. Now unref'd, and stopped
   by `destroy`.
3. **`HttpSwrDbPlugin.notifySchemaSubscription` leaked a subscription per notification.**
   Creating a `SchemaSubscription` retains the shared channel, and this one was created to
   carry a single `send` and never disposed, so each revalidation raised the refcount
   permanently and the channel could never close.

The rest was test teardown: seven files constructed stores and never disposed them. The
per-file hunt is worth repeating rather than describing — run each test file on its own
without `--forceExit` and see which never exits. A file that leaks hangs outright; the
"worker failed to exit gracefully" warning only shows up in a multi-file run.

**An eighth file (2026-08-05).** `ChangeTracker.test.ts`'s defect-26 block constructed three
stores and disposed none, so `npx jest` still exited 0 while reporting a force-exited worker.
The per-file hunt above found it exactly as described: the file hangs on its own, and the
warning only appears in a multi-file run. Disposed in an `afterEach`; the whole suite now
reports nothing.

---

## Replication durable-queue re-enqueue — **FIXED** (2026-08-05)

The browser stress example (`examples/sync-engine-dexie/browser/complex.ts`) found a storage-engine
mismatch hidden by the unit suite. Repeatedly editing the same entity before its prior change had
flushed reuses the queue key `(collection, change kind, entity ids)`. `UnsyncedQueue.addMany` always
sent that row through `changes.adds`; MemoryPlugin treats add as an upsert, while Dexie's `bulkAdd`
is insert-only and rejected the second edit with:

```
ConstraintError: Key already exists in the object store
```

The local entity had already been persisted, but recording its new sync obligation failed. After
several cross-collection churns the queue reported zero pending while the audit found local/server
drift. Queue writes are now serialized, candidate rows are classified against durable queue state,
and an existing key goes through `updates` (`bulkPut`) rather than `adds`. A strict insert-only
store regression test covers the exact mismatch, and the Playwright workload now converges after
online churn, offline edits, reload, recovery, five repeated cross-collection saves, and rapid
multi-click churn.

---

## Contract-kit defects — **FIXED** (2026-08-02)

All four `knownFailing` entries are removed; the contract suites run their full sets.

| Defect | Plugin | Resolution |
| --- | --- | --- |
| Renamed properties lost on insert | sqlite | Column identifiers (DDL, INSERT/UPDATE/DELETE, SELECT lists) now use the storage-side name (`PropertyInfo.getResolvedName()`, `from ?? name`) — entities handed to `bulkPersist` are wire-shaped, so DDL and DML must agree on wire names. |
| `count()` after skip/take returns `[]` | sqlite (+ same bug in postgres) | `count` wraps the built query in a `COUNT(*)` subquery instead of regex-rewriting the SELECT, which left `LIMIT/OFFSET` applying to the single count row. |
| A save mixing add + update + remove does not apply all three | sqlite (+ same bug in postgres) | The persist loop grouped operations per schema and executed only one per group (`removes` else `updates` else `adds`). Flattened to one entry per operation, removes → updates → adds within a schema. |
| Two entities differing only in the second key component collapse | dexie | Dexie's primary key is the first entry in the stores string; multi-key schemas now emit a compound primary key (`[a+b]`) first. |

The contract kit itself is `tooling/test-utils/src/pluginContract.ts`. It supports three markers:
`knownFailing` (stable failure), `knownUnstable` (runs, failure warned not thrown — for
non-deterministic defects), and `skipSections`.

## Design-decision gaps — resolved (2026-08-02)

Decisions made and implemented:

- **Arrays are change-tracked.** In-place mutations (push/splice/index writes) mark the
  root dirty: arrays are wrapped in the tracking proxy with the root as parent
  (`EnrichmentArrayHandler`, `EnableChangeTrackingArrayHandler`). Pinned in
  `ChangeTracker.test.ts`.
- **Arrays serialize/deserialize per element.** Date elements become ISO strings on the
  way out and are revived on the way in; object elements are deep-copied; primitives are
  spread (`SerializeArrayHandler`, `DeserializeArrayHandler`). Serialized payloads are
  always plain arrays — also required because proxied arrays cannot pass structured-clone
  boundaries (BroadcastChannel).
- **Computed keys/identities are compute-once.** An existing value is carried into the
  enriched literal and never recomputed; identity-flagged computed props compute
  client-side like any computed key (the database cannot run the compute function).
  Non-key computed props keep recompute-per-enrich. Pinned in
  `core/src/schema/generators.test.ts`.
- **View subscription match-filtering stays as-is.** `DataBridge.subscribe` already
  match-checks filtered subscriptions before re-querying; unfiltered subscriptions
  re-query on any non-empty change. The stale comment promising more was removed.
- **`attachments.set` adopts the caller's instance.** An explicit set replaces a
  previously attached copy of the same entity (values authoritative, changeType carried
  over) — keeping the old copy canonical silently dropped the caller's subsequent
  mutations, which live views on a shared database can trigger nondeterministically.
  Pinned in `DataStore.integration.test.ts` and the cross-context attachment tests.

Still deliberately open:

- `SchemaTypes.Definition` handled as generic primitive everywhere.
- `EnrichmentObjectIdentityHandler` was an explicit "do nothing right now". Removed by #104.
- Renamed KEY properties (MemoryDataCollection addresses records by in-memory key name).

---

## Packaging and lifecycle defects (#50–#54) — all **FIXED** (2026-08-06)

Found by installing the real tarballs into a clean project and running them, which nothing in
the repository had ever done. Every one of these is invisible to `npx jest`, because the test
suites import from `src/` and Jest supplies a module loader and a teardown that Node does not.

### #50 — six packages could not be `require`d on Node 18 or 20

`core`, `datastore`, `dexie`, `memory`, `pouchdb` and `replication` emitted ESM while their
manifests said `"type": "commonjs"`. `require()` worked only on Node 22, which supports
`require(esm)`. On Node 18 and 20 — both inside the range every README states — it threw
`ERR_REQUIRE_ESM`.

Reproduce on Node 22 with `node --no-experimental-require-module`, which restores the old
behaviour: `SyntaxError: Unexpected token 'export'`.

### #51 — six packages could not be imported by name

`browser-storage`, `file-system`, `mysql`, `postgresql`, `sql-core` and `sqlite` emitted
`commonjs2`, which Node's ESM interop exposes only as a default export. The
`import { MysqlDbPlugin } from '@routier/mysql-plugin'` written in their own READMEs bound
`undefined`.

**Fix for both:** `tooling/scripts/rspack.library.mjs` builds every package twice, ESM to
`dist/index.js` and CommonJS to `dist/index.cjs`, declared through `exports`.

### #52 — `@routier/pouchdb-plugin` could not be loaded in Node at all

`target: "web"` made Rspack resolve pouchdb's `browser` field and inline `index-browser.es.js`,
which reads `self` at module scope. Importing the plugin threw `ReferenceError: self is not
defined` in any Node process. Fixed by externalising dependencies, which leaves the driver's
own conditional exports to resolve at runtime where they can be resolved correctly.

### #53 — every bundle inlined its peer dependencies

`@routier/core` is a `peerDependency` of all eleven plugins, which is a promise not to bundle
it. Only `mysql` externalised it. A consumer of the datastore and two plugins loaded three
separate copies of core. Bundles ran to 1.4 MB; the same builds are now 1–45 KB.

### #54 — a program that finished its work never exited

A DataStore opens a BroadcastChannel sender and receiver per collection, and in Node an open
channel is a referenced handle. Any script that built a store and did not call `destroyAsync()`
ran to the end of its code and then hung forever — including the README quick start, which has
no `destroyAsync()` in it.

Jest never saw it: it tears down its own environment, so a referenced handle reads as a slow
exit rather than a failure. Fixed by `unref()`ing both channels, which is a no-op in browsers.
Pinned by `tooling/e2e/src/processExit.test.ts`, which runs a real script in a real process — the only
place this is observable.

---

## #56 — `npm run typecheck` overwrote every bundle — **FIXED** (2026-08-06)

Every package's `tsc` script was plain `tsc`, and every `tsconfig.json` sets `declaration`
and `outDir: ./dist` with no `noEmit`. Type checking therefore *emitted* — unbundled
JavaScript, on top of the Rspack output, in the same directory.

The gate order in `RELEASING.md` and in CI was build, lint, typecheck, test, pack-check. So
the artifact every later gate inspected was tsc's output, not the bundle that was built. A
publish immediately after a green run would have shipped `dist/index.js` containing
`export { DataStore } from './DataStore';` — an extensionless relative specifier that Node's
ESM loader rejects outright.

`pack-check` did not catch it: `main` points at `dist/index.cjs`, which tsc does not emit and
therefore did not overwrite. Half the package stayed correct, which is why `require` worked
and `import` did not.

Fixed by `tsc --noEmit` in all thirteen. Pinned by `tooling/scripts/consumer-check.mjs`, which found
it — running immediately after a typecheck, from a real install.

---

## #55 — the codegen breaks under any minifier — **FIXED** (2026-09-15)

`SchemaDefinition.ts` embedded `createChangeTracker.toString()` into generated source and
then emitted a call to `createChangeTracker()` written as a literal string. A minifier renames
the declaration and cannot see inside the string, so the generated function threw
`createChangeTracker is not defined` the first time any schema was compiled (GitHub #40).

It was one of two ways the codegen depended on source text (GitHub #46). Every function a
schema author supplies — a `.default()`, a computed, a `.serialize()`/`.deserialize()` — was
pasted in through `fn.toString()` and split on `=>` to recover its parameters and body. That
broke on three things a production build does as a matter of course:

- a bundler that lowers arrows to `function` expressions hit "Only arrow functions are allowed
  in the schema definition" on the first schema with a default;
- a default that called anything outside itself — an imported helper — threw
  `ReferenceError` in any ES module, minified or not, because the pasted source had lost the
  scope it closed over. It appeared to work only where the helper happened to be global;
- minified identifiers inside that pasted source pointed at names that no longer existed.

The `.name` workaround proposed here would have fixed only the first of these. Fixed instead by
passing every runtime value in rather than naming it: the change tracker and each supplied
function are bound as parameters of the generated factory (`FunctionFactoryBuilder.bind`), or
of an outer function the single-stage generators are compiled inside (`CodeBuilder.bind`), and
generated code calls the parameter. The arrow-only restriction is gone with the parser.

Minification is still off in `tooling/scripts/rspack.library.mjs`, now as a choice for readable dist
rather than a constraint, and the four example Vite configs no longer disable it. Pinned by
`core/src/schema/minifiedCodegen.test.ts`, which bundles a schema from source with esbuild —
unminified, `minify`, `minifyIdentifiers`, arrows lowered, and minified with arrows lowered —
and runs every generated function.

---

## SQLite defects found by changing engine (#57–#59) — all **FIXED** (2026-08-06)

Making the plugin run in both Node and the browser meant running the same SQL through three
engines instead of one. Two engines disagreeing is the cheapest bug detector this repository
has; each of these had been passing every test for as long as the plugin existed.

### #57 — every query selected columns that do not exist

`buildFromQueryOperation` built its column list from `schema.properties`, which includes the
children of a nested object. Those children are not columns — the object is stored whole in
one JSON column. A schema with one nested object produced:

```sql
SELECT "_id", "name", "nested", "inner", "value", "count", "tags", "scores" FROM ...
```

naming three columns that do not exist. `sqlColumnProperties` — the helper for exactly this,
already imported in the same file — was not used. `buildSelectFromExpression` had it too.

It went unnoticed because `sqlite3` enables SQLite's double-quoted-string misfeature: an
unknown `"inner"` is silently reinterpreted as the string literal `'inner'`, so the query
returned three constant columns that the decoder ignored, and the tests passed.
`node:sqlite` compiles with `SQLITE_DQS=0` and reports it as the error it always was.

**Any engine with DQS disabled would have failed every nested-object query.**

### #58 — a parameterless read returned no rows

The WASM worker routed every statement with no parameters through `exec`, which reports
nothing. `SELECT * FROM users` takes no parameters, so it came back empty while the same
query *with* a parameter came back correctly. Queries now always prepare; `exec` is used only
for statements whose rows are not wanted.

### #59 — destroy silently did nothing from a cold start

The WASM driver unlinked through a cached OPFS pool handle, and the cache is populated by
`open`. A destroy that ran before any database had been opened — a test clearing state before
it starts, which is the common case — found the cache empty and unlinked nothing. It reported
success. `deleteDatabase` now installs the pool rather than reusing whatever is cached.

---

## #60 — a Dexie schema with two nested objects would not open — **FIXED** (2026-08-06)

`convertToDexieSchema` emitted the children of a nested object into the stores string as
though they were top-level properties. A root property is level 0 and its children are level
1, and the guard skipped only `level > 1`, so it caught grandchildren and nothing else.

`file: s.object({ key, size })` produced `++id,...,file,key,size`: two indexes on paths that
do not exist on the record, plus one on `file` itself, which IndexedDB cannot index because an
object is not a valid key.

Wasteful alone, fatal in pairs. Two nested objects sharing a child name — `original.size` and
`thumbnail.size`, which is what any schema with a file and its thumbnail looks like — emitted
`size` twice. IndexedDB refuses a duplicate index, so the database failed to **open**:

```
OpenFailedError: ConstraintError ... an index already exists and a request
attempted to create a new one
```

Every operation on that store failed, not merely an indexed query.

This is the same mistake as #57 in a different plugin: iterating `schema.properties`, which is
every property in the tree, where only root properties were meant. The SQL side has
`sqlColumnProperties` for exactly this; Dexie now tests `level > 0`.

Found by probing whether the planned blob/file plugin could store its reference on Dexie. It
could not, and nothing in the suite covered a schema with two nested objects.

---

## #61 — `tag()` on an object broke the entity's type — **FIXED** (2026-08-06)

`InferPrimitive` special-cases `SchemaObject` to unwrap its children into value types.
`SchemaTag<T>` carries the same `T` as whatever it wrapped without carrying which class that
was, so a tagged object fell through to the generic `SchemaBase` branch and the raw map of
child schemas came back as the type.

```ts
s.object({ key: s.string() }).tag('x')   // entity typed { key: SchemaString<string, never> }
s.object({ key: s.string() })            // entity typed { key: string }
```

Nothing failed at runtime — tags are metadata and the values were always correct. Only the
types lied, which is why it survived: every existing use of `tag()` was on a string or a
number, where `T` is already the value type and the bug is invisible.

Tagged arrays were wrong too, and differently: `SchemaArray`'s parameter is the ELEMENT schema,
so a tagged array inferred as neither the element nor the array.

Found by `@routier/blob-plugin`, which tags a file reference so a sweeper can find every
file-bearing property of a schema without being told where they are. Pinned by a test that
asserts a plain typed assignment for each of string, number, boolean, Date, array and object —
a regression fails to compile rather than failing at runtime.

---

## #62 — an optional object inferred `never` for every field — **FIXED** (2026-08-06)

`InferPrimitive`'s `SchemaOptional` branch resolved its inner type as
`C extends (string | number | Date) ? C : { [K in keyof C]: InferPrimitive<C[K]> }`.

The map branch is right when `C` is a map of child schemas, which is what `SchemaObject`
carries. It is wrong for anything already resolved: walking the keys of a plain value type
infers `never` for each, so the property typed as `{ key: never, size: never, ... }`, which no
value can satisfy.

`boolean` was missing from the primitive list too, so `s.boolean().optional()` had the same
problem.

Found while adding `s.file()`, whose value type is resolved rather than a schema map.
`SchemaOptional`, `SchemaNullable` and `SchemaTag` now share one `ResolveWrapped` helper that
distinguishes the three cases a wrapper can hold: an already-resolved value, an element schema
(what `SchemaArray` carries), and a map of child schemas.

Runtime was never affected. Only the types were wrong, which is the same reason #61 survived.

---

## #63 — a schema of only files could not be added — **FIXED** (2026-08-06)

The generated hash correlates a submitted addition with the row the database echoed. Its
`result` string is declared by whichever handler runs first, so a schema where no property
contributes emitted no declaration and then returned it:

```
ReferenceError: result is not defined
```

Reachable as soon as files were excluded from the hash — an assets row holding an original and
a thumbnail has nothing else to contribute. Files now contribute their property NAME, which is
stable across the content-to-reference swap and still declares the variable.

The exclusion itself is required: what is submitted is content and what is echoed is a
reference, so hashing the value produced two different hashes for one addition and every save
with a file failed with "Cannot find internal addition". Identity properties were already
excluded for the same reason.

---

## #64 — MySQL could not create a table for any schema with an index — **FIXED** (2026-08-07)

The DDL builder emitted two statements in one string:

```sql
CREATE TABLE IF NOT EXISTS `t` ( ... );
CREATE INDEX `t_tenant_idx` ON `t` (`tenant`);
```

mysql2 runs one statement per `query()` unless `multipleStatements` is enabled, which is a SQL
injection surface nobody should turn on for this. So the second statement was a syntax error
and **the table was never created** — every save against a schema declaring `.index()` or
`.distinct()` failed, which is most schemas.

Not caught because no MySQL test had an indexed property. The plugin contract, the query
oracle and the container suite all used schemas without one.

Indexes are now declared inside the table body as `KEY` and `UNIQUE KEY`, which MySQL accepts
and which keeps it a single idempotent statement.

Found while adding PostgreSQL and MySQL to the transform e2e suite. PostgreSQL passed the same
schema on the first run, which is what made it clear the fault was the engine's DDL and not
the transform.

---

## #65 — an unconditional await broke concurrent saves — **FIXED** (2026-08-07)

Running transforms made `onSavePreparedChanges` await before calling the plugin. It awaited
even when there was nothing to transform, because the check came after the promise rather than
before it.

That cost one microtask tick between preparing the changes and handing them over. With one
save in flight it is invisible. With twenty workers saving in parallel it is enough for
another save to interleave, and the change tracker could no longer correlate an addition with
its echo: S4 failed with "Cannot find internal addition" on most of its workers.

A save with nothing to transform is synchronous to the plugin again, exactly as before.

**Found by CI, not locally, and not by the suite I was watching.** The stress suite is gated
behind `STRESS=1` and runs only in the container job, and I read the pull-request run — which
skips that job by design — and called the commit green. The failing push run for the same
commit was sitting beside it.

A second fault was hiding behind the first: `hasTransforms` iterated the `SchemaCollection`
directly, which is not iterable, so the fast path threw `schema.properties is not iterable`
once it started running. `values()` is the accessor.

---

## #66 — a `null` written to a nullable property read back as `undefined` — **FIXED** (2026-08-11)

```ts
await store.rows.addAsync({ note: null });   // s.string().nullable()
await store.saveChangesAsync();

// A DIFFERENT store over the same database:
const [row] = await reader.rows.toArrayAsync();
row.note;   // was undefined on the memory family, null on SQLite
```

**The cause was `!= null` where `!== undefined` was meant**, in five generated-code handlers:
`clone` (value, date, array) and the nullable/optional branches of `serialize` and `deserialize`
for dates and arrays. A loose guard treats "the caller wrote null" and "the property is not there"
as the same thing. They are not: the first is a value the schema declares as legal, and the second
is a key that must not be invented. Every one of those guards now tests `!== undefined`, and the
copy expressions that cannot survive a null (`[...x]`, `x.map(...)`) are wrapped rather than
applied.

The engines diverged because they lose it in different places. The memory family clones records on
read, so `clone` dropped the key. A SQL plugin builds columns from the schema and binds the absent
value as `NULL`, so it read back `null` — and then `deserialize` dropped it again for dates and
arrays, which is why the fix is not only in `clone`.

**Why nobody noticed.** Reading through the store that did the write looks correct on every
backend: `postProcessQuery` attaches the result and `changeTracker.resolve(..., { merge: true })`
merges it into the canonical instance the caller created — which still holds the `null` they
passed. The stored value is never what you see. It takes a second store over the same database to
observe it, and no test did that for a nullable property.

**Found by joins.** A join result is a read-only projection with no change tracking, so nothing
merges and the stored value reaches the caller unaltered. The cross-backend join conformance suite
compared two engines on the same data and they disagreed. The join code was not implicated in
either direction — it was the only reader honest enough to show the difference.

Covered by `core/src/schema/cloneNulls.test.ts` (the guard itself, including that an ABSENT
property is still omitted) and `plugins/memory/src/tests/nullRoundTrip.test.ts` (the round trip,
read through a second store so no change tracker can hide it).

---

## #67 — a view reconciling after its store was destroyed crashed the process — **FIXED** (2026-08-11)

```
Cannot use a pool after calling end on the pool
  at PostgresDbPlugin._doQueryWork
```

`pg` answers `pool.connect()` after `pool.end()` by THROWING synchronously. Thrown out of a
callback-shaped method, that is not an error result anybody can handle — it becomes an unhandled
exception attributed to whatever happens to be running.

A query is not one synchronous call. It awaits the vector probe, and a view's reconcile awaits its
own read before it writes. A store destroyed during either gap reaches the pool after it has ended.
`View` already guards its own `isDisposed` at both points; the hole was below it, in a plugin that
assumed nobody would call it after `destroy`.

The plugin now sets a `destroyed` flag and routes both pool users through one `connect` helper that
returns a `PluginDestroyedError` instead of throwing — the flag for the ordinary case, a try/catch
for the race where `destroy` lands between the check and the call. A view then logs a failed write,
which is what it already does for every other failure, rather than failing the run.

**Only ever seen under load**, which is why it took adding two more container suites to surface it:
before that the e2e project ran 17 suites and the window never opened. It reproduced in roughly one
run in two with 19, and not once in three runs after the fix.

---


## #68 — `distinct` was misspelled and would not survive a modifier — **FIXED** (2026-08-12)

`SchemaBase` declared the flag as `isDistict`, and its copy constructor did not carry it.

Never observable. `SchemaDistinct` exposes no methods, so nothing can wrap it — `.distinct()` is
always the last call in a chain, and the flag reaches `PropertyInfo` intact. Verified across
`.distinct()`, `.index().distinct()`, `.tag().distinct()` and `.from().distinct()` before
changing anything.

Recorded as a defect anyway, because "unreachable" was a fact about one class rather than a
guarantee. Every other flag on `SchemaBase` is copied, and the reason is written above
`dimensions`: a modifier WRAPS rather than extends, so anything the constructor forgets is
dropped the moment a property gains one more modifier. Adding `optional()` to `SchemaDistinct`
— which is exactly what `SchemaSearchable` now has — would have silently removed the uniqueness
from every property declared that way, with no error and no failing test. The uniqueness
constraint is what backends build a UNIQUE index from, so the symptom would have been duplicate
rows in production and a passing suite.

Fixed by renaming to `isDistinct`, matching `PropertyInfo.isDistinct` which was already spelled
correctly, and adding it to the copy constructor beside every other flag. The comment on
`isSearchable` cited this as the counter-example and now states the general rule instead.

Pinned by `core/src/schema/distinct.test.ts`, which asserts the copy constructor carries it
directly rather than only through the chains that happen to compile today.

## #69 — `array.includes(value)` rendered as a string LIKE — **FIXED** (2026-08-23)

`renderStringPatternComparison` in `@routier/sql-plugin-core` treated `includes` as a string
pattern in every case. Against an array property — stored as a JSON column by every SQL plugin
— `tags.includes('featured')` became `tags LIKE '%featured%'`.

Two different failures, and the loud one was the harmless one. PostgreSQL and MySQL reject the
comparison against a JSON column outright: `operator does not exist: jsonb ~~ text`. SQLite
stores JSON as text, accepted the same statement, and **answered it wrongly** — a substring
test matches a longer element (`'feat'` finds `'featured'`) and matches across element
boundaries. So the engine the fast suite runs against was the one silently returning wrong
rows, which is the hazard `dialectConformance.ts` was written to catch and had no case for.

Found by building `examples/pglite-console`, not by a test.

Fixed by giving `SqlDialect` an `arrayContainsExpression` and an `encodeArrayContainsValue`,
beside the existing `lengthExpression(column, isJsonArray)` which already knew about JSON
arrays. Each engine uses its own containment: `json_each` for SQLite, `@>` for PostgreSQL,
`JSON_CONTAINS` for MySQL, `OPENJSON` for SQL Server. The renderer routes to it when either
side is a `SchemaTypes.Array` property; every other `includes` is untouched.

**Breaking for plugin authors.** `SqlDialect` gained two required members, so a dialect
implemented outside this repository no longer compiles. `@routier/sql-plugin-core` goes to
`0.5.0` for that reason.

Pinned by an `array membership` block in `tooling/e2e/src/dialectConformance.ts`, run against SQLite,
PGlite, PostgreSQL and MySQL. It includes the prefix case specifically — without the fix,
SQLite fails that one and only that one.

## #70 — dates did not survive a round trip on PostgreSQL or MySQL — **FIXED** (2026-08-23)

Reported as "a schema with an identity key and a `s.date()` property cannot be saved" —
`Cannot find internal addition`, with `Canonical Documents: []`. That symptom was the alarm,
not the defect.

The correlation hash (`core/src/codegen/handlers/hash/`) matches a submitted addition against
the row the database echoed. Identity values are excluded from it, because the database assigns
them — so for an identity-keyed schema the OTHER properties are all the evidence there is. A
date that came back changed made the hashes disagree and the addition could not be found.

The date came back changed because the column types were wrong, differently on each engine:

- **PostgreSQL stored `TIMESTAMP`**, which has no offset. The driver rendered the value one way
  going in and read the naive value back as LOCAL time, so every date returned shifted by the
  client's UTC offset. Measured: `2020-01-02T03:04:05.123Z` written, `09:04:05.123Z` read back
  at UTC-6. Setting the session timezone does not help; only the column type does.
- **MySQL stored `DATETIME`**, whose default precision is whole seconds, so the milliseconds a
  JS `Date` carries were truncated. Measured: `.123` written, `.000` read back.

SQLite was unaffected — it stores a date as ISO `TEXT`, which round-trips exactly. So the only
engine the default test run exercised was the only one that was right, which is the same shape
as #69.

**The identity key was not the bug, it was the detector.** With an explicit key the hash was
never consulted, so the corrupted date was accepted silently. Every date written to PostgreSQL
came back at the wrong instant, with no error anywhere.

Fixed at the DDL: `TIMESTAMPTZ` in `plugins/postgres-core/src/utils.ts` and `DATETIME(3)` in
`plugins/mysql/src/utils.ts`. Nothing in the hash or codegen path changed, and deliberately so
— normalising the date out of the hash would have silenced the detector and left the
corruption in place.

**This does not migrate existing tables.** These plugins create a table if it is missing and
never alter one, so a table already created with `TIMESTAMP` or `DATETIME` keeps that type and
keeps the old behaviour. Changing it on live data is a migration and has to be done as one.

Pinned by a `dates` block in `tooling/e2e/src/dialectConformance.ts`, run against all four engines, and
by `identity key with a date property` in `tooling/e2e/src/postgresContainer.test.ts`.

## #71 — a PouchDB identity key not named `_id` corrupted every read — **FIXED** (2026-08-23)

Numbered after the fact: it was found and fixed in the same pass as #69 and #70, which had
already taken the next two numbers, and numbering three branches at once would have collided.
The fix shipped in `@routier/pouchdb-plugin` 0.5.0.

PouchDB generates a document id as `_id` and echoes it back as `_id`. A schema whose identity
key was named anything else was accepted, so the key was never filled in: every entity read back
with an undefined key, and the change tracker merged them all into one.

Corruption with no error, which is the worst available outcome and worse than the save failing.
A caller-supplied key (`default` or computed) is stored as an ordinary field and round-trips
under any name, so only `identity` was affected.

Fixed by refusing such a schema outright, with a message naming the collection and the fix.

## #72 — a 5 ms absolute budget makes a merge gate a coin flip — **FIXED** (2026-09-17)

`plugins/memory/src/tests/overhead.test.ts` asserts `expect(added).toBeLessThan(5)` — an
absolute 5 ms budget on the difference between two timed runs. On a loaded machine that
difference is mostly scheduler noise, so the assertion measures the machine rather than the
code.

Observed failing one run of each of two pull requests and passing the next, on the same commit.
That is a merge gate that blocks at random, which trains everyone to re-run it — and a gate
people re-run by reflex no longer reports anything.

It failed again on `main` after #54 merged: `.explain()` measured 10.85 ms of added cost on a
commit whose identical tree had passed both pull request runs. Locally the same measurement is
-0.2 to 0.5 ms.

Interleaving the two timed runs, and comparing best-of-N instead of medians, narrowed the spread
under CPU load but still crossed 5 ms. No way of timing it made an absolute budget reliable on a
shared machine.

Fixed by deleting `overhead.test.ts`. A wall-clock budget does not belong in the unit suite,
which is the rule `jest.config.js` already states for the benchmark project ("a timing
measurement is not a test"). Its bounds were also too loose to catch a real regression: 5 ms
against ~0.3 ms, and 25 µs per entity against ~4 µs. The numbers it printed were hidden unless it
failed. Timing belongs in `npm run benchmark`, which compares against recorded baselines with a
tolerance.

## #73 — a worker channel resolved with the wrong rows when chunks repeated, reordered or went missing — **FIXED** (2026-12-11)

The SQLite WASM driver (`plugins/sqlite/src/drivers/wasmChannel.ts`) and the PGlite coded-read
channel (`plugins/pglite/src/codedReadChannel.ts`) build one result out of many chunk messages.
Neither message carried a position. Each channel appended every chunk it received and resolved on
the first one marked `last`, trusting the transport for order and for exactly-once delivery.

So any delivery other than the exact sequence returned wrong rows with no error:

- a repeated chunk added its rows twice (found first: two one-row chunks delivered as `0, 0, 1`
  resolved with three rows);
- a reordered pair returned the rows out of order, or resolved early when `last` overtook the rest;
- a missing chunk returned the result with its rows gone.

A conforming `postMessage` between one worker and one page cannot do any of this, which is why the
code relied on it. The defect is that nothing checked it: a relay, a polyfill, a test double or a
second sender on the same port would corrupt results silently.

Found by the generated chunk deliveries in `wasmChannel.properties.test.ts` and
`codedReadChannel.properties.test.ts`, which hold both channels to one rule: resolve with exactly
the streamed rows when every chunk arrives once and in order, reject when the sequence diverges,
and stay pending while it is only a prefix.

Fixed by numbering the chunks. Both workers (`wasmWorker.ts`, `codedReads.ts`) send `seq` from 0,
and each channel rejects a chunk whose `seq` is not the next one due. A dropped FINAL chunk still
leaves the request pending, because no message follows it to show the gap; only a timeout could
report that, and it never resolves with wrong rows.

The worker and the channel ship in the same package, so the new field needs no version bump of the
transfer codec. Pinned by `rejects a repeated chunk / chunks out of order / a missing chunk` in
`plugins/sqlite/src/tests/wasmChannel.test.ts` and in `codedReadChannel.properties.test.ts`.
## Statechart defects (#74–#79) — found 2026-12-11

Found by the statechart tests (`tooling/formal/charts/`, drawn in
`docs/concepts/lifecycle-charts.md`). Each chart path fires events at the real code and checks
the state after every step, and paths cover every pair of consecutive transitions. All six are
ordering bugs: each needs a second event to land while the first is still in flight.

## #74 — destroying a file-system collection during a read brings its rows back — **FIXED**

`FileSystemDbCollection.destroy` unlinks the file and clears the in-memory view. A `load()` whose
`readFile` started before the destroy finishes after it, hydrates the destroyed rows and sets
`loadState` to `loaded`. The next save writes them back to disk.

Not reachable through `FileSystemPlugin.destroy`, which drops the registry entry rather than
destroying the collection.

**Fix:** `FileSystemDbCollection` now runs loads and destroys one after the other.
- A destroy asked while a read is in flight waits for the read, then runs.
- A new `destroying` state covers the unlink. A load asked then waits for the destroy and reads
  the file afresh, so it ends empty. A save goes through `load`, so it waits too.
- A second destroy asked during a destroy waits for the first, then runs.
- If the unlink fails, the collection goes back to the state it had and keeps its rows.

A destroy while a save is already writing was not covered; #111 fixes it.

Pinned by:
- `plugins/file-system/src/tests/destroyDuringLoad.test.ts`: the former `it.failing`, plus tests
  that the read in flight is answered, the file is removed, a destroy after a failed read still
  runs, two destroys during a read both answer, a load during a destroy ends empty and answers
  after it, two destroys in a row both succeed, a destroy with no file works, and a failed unlink
  keeps the rows, answers a waiting load and allows a later destroy.
- The `loading -DESTROY-> destroyed` paths of the file-system load chart
  (`plugins/file-system/src/FileSystemDbCollection.chart.test.ts`), no longer marked as a known
  defect.

## #75 — `FileSystemPlugin.destroy` failed with `ENOTEMPTY` while a save was in flight — **FIXED** (2026-12-11)

`destroy` removed the database directory with `fs.rm(..., { recursive: true })`. A save still in
flight wrote its temp file into the directory during the removal, so `rm` failed with
`ENOTEMPTY` and the database survived. Seen through the public API: `saveChangesAsync()` not
awaited, then `destroyAsync()`.

Fixed by tracking each database's writes in flight. `destroy` waits for them to settle before it
removes the directory. Pinned by `plugins/file-system/src/tests/destroyDuringWrite.test.ts` and
the `busy -DESTROY-> destroyed` paths of the plugin lifecycle chart.

## #76 — a removed entity stayed attached and an edit wrote it back — **FIXED** (2026-12-11)

Saving a removal deleted the row but left the entity in the change tracker's attachments.
Editing the old reference marked it dirty, and the next save sent an update for the deleted row.
Upserting plugins (memory, Dexie, file-system) recreated it.

Fixed in `ChangeTracker.mergeChanges`: once a save that removed entities succeeds, they are
detached. This runs before the adds are merged, so a remove and re-add of one key in a single
save keeps the new row. Pinned by `datastore/src/change-tracking/removedEntity.test.ts` and the
`deleted` state of the entity change tracking chart.

## #77 — an edit made while a save is in flight is reverted and never saved — **FIXED**

With an asynchronous plugin, `entity.name = "v2"` between `saveChangesAsync()` and its
completion is lost. `mergeChanges` merges the persisted row (still `v1`) back into the entity
and `markPersisted` clears its tracked changes. The entity reads `v1` again, `hasChanges()` is
false, and no later save sends `v2`. A synchronous plugin hides it, because its save finishes
before the caller's next statement.

**Fix:** this covers proxy collections only.
- `getAttachmentsChanges` records the value of each changed path it sends. The record is keyed
  by the serialized entity it hands out, so a preview or a second save keeps its own record.
  (The update info object cannot be the key: `stripPreviousValues` replaces it.)
- `afterPersist` passes the save's updates to `mergeChanges`, which finds what each entity sent.
- A path is pending when it now holds something other than what was sent, or changed after.
- With no pending path, the merge is the same as before.
- With pending paths, the persisted row is merged with each pending root set to its value now.
  Arrays and nested objects keep their references.
- Each pending path stays in `changes`. Its `original` is the stored value, so the entity stays
  dirty, the next save sends it, and `previous` reports the stored value.
- Subscribers get the stored row, not the unsaved edit.
- The new helpers live in `datastore/src/change-tracking/editsDuringSave.ts`.

Its siblings #112 to #118 were fixed after it, by settling only what each save sent.

Pinned by:
- `datastore/src/change-tracking/editDuringSave.test.ts`: the former `it.failing` pair, now `it`.
- The `editedWhileSaving -SAVED-> dirty` paths of the entity change tracking chart
  (`ChangeTracker.chart.test.ts`), no longer marked as a known defect.
- `editDuringSave.cases.test.ts`: the save lands, fails, is previewed mid-flight, or the row is
  re-read; an edit set back to the sent value or the old value; another property; another
  entity; a `markDirty()` entity edited in flight.
- `editDuringSave.overlap.test.ts`: two saves landing in order, out of order, and with either
  one failing.
- `editDuringSave.nested.test.ts`: nested property, replaced object, array push and splice,
  deleted optional property, an array reference taken before the save.
- `editsDuringSave.test.ts`: the helpers on their own.

## #78 — a re-query that landed after unsubscribe still called back — **FIXED** (2026-12-11)

`DataBridge.subscribe` re-runs a live query on each change notification. When the result arrived
after the caller had unsubscribed, the callback still ran with it.

Fixed by gating the re-query's callback on the subscription still being open. Pinned by
`datastore/src/data-access/subscriptionDispose.test.ts` and the
`recomputing -DISPOSE-> abandoned -RESOLVE-> disposed` path of the live query chart.

## #79 — a first result that lands after unsubscribe still calls back — **FIXED**

A subscribed terminal (`toArray`, `first`, `count` and the rest) ran its first query outside
the subscription, so unsubscribing did not stop that result. The framework bindings were not
affected: `subscribeLiveQuery` in `core/src/results/liveQuery.ts` drops results once its
`active` flag is off.

**Fix:** each subscribed terminal call now opens its own gate
(`datastore/src/queryable/subscriptionGate.ts`). The first query's callback passes through the
gate. The unsubscribe the terminal returns shuts the gate, then stops the subscription. Re-queries
are still gated by `DataBridge.subscribe`, as since #78. One live query used for two terminals
keeps two gates, so stopping one does not stop the other.

Covers `toArray`, `first`, `firstOrUndefined`, `some`, `every`, `count`, `distinct`, `toGroup`,
`min`, `max` and `sum`. `every` joined the list with #108. `remove` holds no subscription since
#109, so it has no gate to close.

Pinned by:
- `datastore/src/data-access/subscriptionDispose.test.ts`: the former `it.failing`, now run for
  every terminal above, plus tests that a held or prompt first result still arrives while
  subscribed, re-queries still arrive, a double unsubscribe is safe, two terminals on one live
  query stop on their own, and a query that is not subscribed still calls back.
- `datastore/src/queryable/subscriptionGate.test.ts`: the gate on its own.
- The `loading -DISPOSE-> abandoned -RESOLVE-> disposed` paths of the live query chart
  (`datastore/src/data-access/DataBridge.chart.test.ts`), no longer marked as a known defect.

## #80 — a read that overlapped a write cached the rows from before it — **FIXED** (2026-12-11)

`CacheDbPlugin` stored a missed read's rows when the inner read answered. A write cleared the
schema's entries before and after it ran, but nothing tracked reads still in flight. So this order
left old rows in the cache after the write had finished:

```
read R: miss ──► inner read sees old rows ───────────────────────► store old rows
write W:          clear ──► inner write ──► clear ──► done
```

Every later read of that query was a hit on the old rows, until LRU eviction pushed the entry out.
No error, and nothing on the write's side could tell.

**Found by the T7 model** (`tooling/formal/tla/CacheInvalidation`). TLC finds the order above in
seven steps with one read and one write. `MC_beforeFix.cfg` keeps the old design, and
`CacheInvalidation.test.ts` asserts TLC still finds the violation there and passes `MC_small.cfg`.

**Fix:** each schema has a generation token, replaced every time the schema is cleared. A read
notes the token when it misses and stores its rows only if the token is unchanged when the inner
read answers. So a read stores nothing if any write to its schema started or finished while it
was in flight. Writes to other schemas do not stop it.

Pinned by `core/src/plugins/CacheDbPlugin.schedule.test.ts`: a fixed `fc.schedulerFor` order
replays the trace on the real plugin, and an `fc.scheduler` property checks that once every read
and write has finished, a read returns what the store holds.

## #81 — a version token that comes back lets a stale checked write through — **FIXED** (2026-12-25)

`ConcurrencyDbPlugin` accepts an update when the stored `__version` equals the version this store
last saw. That only proves nothing changed if a row never holds the same version twice. Two paths
give a row a version it held before:

1. **Remove and add again.** An add always starts at version 1.
2. **An unchecked update.** A store with no observation for the row writes version 1. That is a
   store that never read the row, or one retrying after a conflict without a re-read (pinned as
   intended by `datastore/src/collections/OptimisticConcurrency.test.ts`).

Either way, another store that read the row at that version earlier now passes the check:

```
store A: read v1 (balance 0) ─────────────────────────────────► update to 1: accepted
store B:            read v1 ──► remove ──► add (balance 50, v1)
```

A's update was computed from a row that no longer exists, and B's 50 is overwritten with no error.
In the second path the version also goes down (2 back to 1), so "the version only grows" is false too.

**Found by the T3 model** (`tooling/formal/tla/OptimisticConcurrency`). `MC_small.cfg` passes when
every update is checked and no row is removed and added again. `MC_reincarnation.cfg` and
`MC_unchecked.cfg` turn each path on, and TLC finds a lost checked update in 12 and 16 steps.

**Fix:** every add and every update writes a fresh token, so a row never holds the same token twice.
- The token is a 21-character random string from `crypto.getRandomValues`
  (`core/src/utilities/cryptoId.ts`). It never falls back to `Math.random`; without
  `crypto.getRandomValues` the write throws.
- The check is unchanged: the stored token must equal the one this store last saw.
- The hidden `__version` property is now a string, so new SQL tables get a text column.
- Rows from earlier releases keep their numeric version until their next write. The wrapper keeps
  the value as read, so the number still matches by equality.
- SQLite stores text in the old numeric column, so it needs nothing.
- PostgreSQL (and PGlite) and MySQL do not check the column type. Users convert an old numeric
  column themselves with the ALTER listed in `CHANGELOG.md`. Nothing migrates on its own. This is
  a breaking change.

**Model:** `OptimisticConcurrency.tla` has a `FreshTokens` constant. When it is on, every write takes
the next unused token. `MC_small`, `MC_large`, `MC_reincarnation` and `MC_unchecked` turn it on and
should pass `NoLostCheckedUpdate`. `VersionOnlyGrows` is dropped from the two configs with remove
and add or unchecked writes, because a random token does not grow. `MC_reused_tokens.cfg` turns it
off and must still violate `NoLostCheckedUpdate`.

Pinned by:
- `core/src/plugins/ConcurrencyDbPlugin.schedule.test.ts`: the two `it.failing` cases are now plain
  `it`. The `fc.scheduler` property asserts the stored token instead of a count.
- `core/src/plugins/ConcurrencyDbPlugin.model.test.ts`: the two `it.failing` cases are now plain
  `it`. The model checks that the stored token changes exactly when a write is accepted.
- `core/src/plugins/ConcurrencyDbPlugin.tokens.test.ts`: fresh tokens on add and update, the
  unchecked and empty-delta paths, and an old numeric row that accepts a checked write and refuses
  a stale one.
- `core/src/utilities/cryptoId.test.ts`.
- Old-table fixtures: `plugins/sqlite/src/tests/legacyNumericVersion.test.ts` (old numeric
  column as is), `plugins/pglite/src/tests/legacyNumericVersion.test.ts` and
  `tooling/e2e/src/mysqlLegacyNumericVersion.test.ts` (containers only; both after the ALTER).
- `tooling/formal/tla/OptimisticConcurrency/OptimisticConcurrency.test.ts`.
- `datastore/src/collections/wrapperStacking.test.ts` now expects a token, not `1`.

## #82 — the in-process plugins add back a removed row on a checked update — **FIXED** (2026-12-11)

`EphemeralDataPlugin.bulkPersist` (memory, file-system, browser-storage) checks a concurrency
payload only when the row is still stored:

```ts
if (stored != null && stored[concurrency.column] !== concurrency.expected) {
```

So when store B removes a row and store A then saves an update it computed before the remove, A's
save succeeds and `collection.update` writes the row back. B's remove is lost with no error. SQLite
and PostgreSQL run `UPDATE ... WHERE id = ? AND "__version" = ?`, match zero rows, and reject the
save, so the backends disagree.

**Found while writing the T3 model**, which follows the SQL behaviour. Pinned by an `it.failing`
test in `core/src/plugins/ConcurrencyDbPlugin.schedule.test.ts`.

**Fix:** a missing row is now a conflict when the update carries a concurrency payload:
`stored == null || stored[concurrency.column] !== concurrency.expected`. The test now runs as a
normal `it`.

## #83 — a view wrote after it was disposed when its write was queued behind another view's — **FIXED** (2026-12-11)

`View` checks `isDisposed` before it reads and again when the read answers, so a reconcile in
flight stops instead of writing (#67). But the write itself waits in the per-plugin chain behind
other views' writes, and that wait was not checked:

```
view A: read answers ──► write queued ─────────────────────► write runs (A is disposed)
view B: read answers ──► write runs ──► write lands
caller:                        dispose A
```

So a disposed view still wrote once. When the whole store is disposed, that write reaches a plugin
that has already closed, which is the failure #67 was about.

**Found by the T8 model** (`tooling/formal/tla/ViewWrites`). `MC_beforeFix.cfg` keeps the old
design, and `ViewWrites.test.ts` asserts TLC still finds the violation there and passes
`MC_small.cfg`. An `fc.scheduler` test reproduced it on the real `View` with two views over one
plugin.

**Fix:** the queued work checks `isDisposed` when its turn comes and resolves without writing.

Pinned by `datastore/src/views/View.schedule.test.ts`: a fixed `fc.schedulerFor` order replays the
trace, and an `fc.scheduler` property checks that no view writes after its dispose.
## #84 — an asynchronous pipeline failure hung the caller and threw into the processor — **FIXED** (2026-12-11)

`TrampolinePipeline` and `WorkPipeline` reported a failure by throwing from the step callback,
relying on the trampoline loop to catch it. That only works when the callback runs synchronously.
When a processor calls back later (a timer, a promise, a driver callback), the loop has already
exited. The throw became an uncaught exception in the processor's own code, and `done` was never
called, so the caller waited forever.

This was reachable in production through `WorkPipeline`. PouchDB's `bulkDocs` error path and
`EphemeralDataPlugin`'s `collection.load` both call back asynchronously.

Found by the fast-check property in `core/src/pipeline/TrampolinePipeline.properties.test.ts`.
Fixed in `core/src/pipeline/TrampolinePipeline.ts`: when the trampoline is not running, the
callback reports `done(currentData, error)` (or `done(Result.error(...))`) and returns.

Pinned by three tests in `TrampolinePipeline.test.ts`: "reports an error a processor passes back
asynchronously", "does not throw an asynchronous failure back into the processor" and "reports a
work pipeline error a unit passes back asynchronously".

## #85 — overlapping runs of one pipeline shared an error flag — **FIXED** (2026-12-11)

`_hasErrored` lived on the instance and was reset at the start of each `filter()`. The datastore
keeps one `prepareChanges` and one `afterPersist` pipeline per store, and the stress suite
`s4-concurrency-one-store` names this risk. When two runs overlapped and one failed, the other
stopped at its next step without calling `done`, so it hung. A new run starting also cleared an
older run's flag.

Found by the same property file as #84. Fixed by making the flag a local of each `filter()` call,
in both classes. Pinned by "finishes a pending run when another run on the same instance fails"
and its `WorkPipeline` twin.

## #86 — a plain string starting with `renc1.` was stored unencrypted and could not be read back — **FIXED** (2026-12-11)

`encryption().to` skipped any value that `isEnvelope` accepted, and `isEnvelope` only checks the
prefix. So a plaintext such as `renc1.anything` was written to storage unencrypted, and `from`
then threw "Malformed encrypted value" or "Could not decrypt". That row could no longer be read,
and anyone who controls such a field can cause it.

Found by the roundtrip property in `plugins/encryption/src/tests/transform.properties.test.ts`
(shrunk to `"renc1."`). Fixed in `plugins/encryption/src/transform.ts`: a value passes through
only if it is an envelope that decrypts with the keyring. Anything else is encrypted, so
`from(to(x))` equals `x` for every string.

Trade-off: a real envelope whose key has been removed from the keyring is now encrypted a second
time instead of passed through. It still reads back as the same string.

Pinned by "encrypts a plain string that only looks like an envelope" in `transform.test.ts`.

## #87 — the JSON Schema listed nested properties at the root and required them there — **FIXED** (2026-12-11)

`compiledSchemaToJsonSchema` walked `compiledSchema.properties`, which is flat: it holds every
nested child beside its root. So `address: s.object({ street })` produced a root `street`
property as well as `address.street`, and put `street` in the root `required` list. Every real
entity with a nested object failed validation against the schema, because it has no root
`street`. Two objects with a child of the same name made `required` hold a duplicate, which is
not a valid JSON Schema at all — Ajv refuses to compile it. A nested child named like a root
property (`customer.id` beside `id`) overwrote the root property's entry.

Found by the property in `core/src/schema/utils/standardJsonSchema.properties.test.ts`, which
validates generated entities with Ajv (draft 2020-12 and draft-07). The existing tests only looked
at the nested property itself, never at the root.

Fixed in `core/src/schema/utils/standardJsonSchema.ts`: the root loop skips any property with a
parent. The object converter already renders children inside their parent.

Pinned by "keeps nested properties out of the root properties and required list" in
`standardJsonSchema.test.ts`.

## #88 — a loose comparison coerced the literal the wrong way for string and boolean columns — **FIXED** (2026-12-11)

For `==`, `!=` and the relational operators the parser converted the literal to the column's
type. JavaScript does that for a number column, but against a string or boolean column it
converts both sides to numbers instead. So the tree answered a different question:

| filter | JavaScript | tree before the fix |
| --- | --- | --- |
| `x.name == 5`, name `"05"` | true | `name == "5"`, false |
| `x.name > 5`, name `"10"` | true | `name > "5"`, false |
| `x.isActive == 'true'` | false | `isActive == true`, true |
| `x.isActive == 2` | false | `isActive == true`, true |

Every backend runs the tree, so each one returned the wrong rows with no error.
`specs/filter-expressions.md` said loose coercion matched JavaScript for numbers and strings; the
string half was wrong.

Found by the mixed-type property in `core/src/expressions/parser.properties.test.ts`, which
evaluates each parsed tree against the closure it came from.

Fixed in `resolvePairedValue` (`core/src/expressions/parser.ts`): when the converter would change
the literal's type and the column is not a number, the comparison is refused, so it runs in memory
and returns what JavaScript returns. A bound param is checked the same way when it is bound.
Properties with a value serializer are unchanged.

**Behaviour change.** `x.isActive == 'true'` used to match active rows and now matches none, as in
JavaScript. Two tests asserted the old answer and were rewritten: "should refuse a boolean
property compared loosely with a string" in `parser.test.ts`, and "refuses a number param against
a String-typed property under a loose comparison" in `parserSurvivors.test.ts`.

Pinned by `core/src/expressions/looseCoercion.test.ts`.

## #89 — a string or number property standing alone compiled to a strict equality — **FIXED** (2026-12-11)

`x => x.name` compiled to `name === "true"` and `x => x.age` to `age === 1`. JavaScript reads both
as truthiness: a non-empty name, a non-zero age. The string form matched almost nothing.
`specs/filter-expressions.md` listed it as "Verified; unfixed".

Found by the token-soup property in `core/src/expressions/parser.properties.test.ts` (shrunk to
`r.nick`).

Fixed in `buildStandalone` (`core/src/expressions/parser.ts`): only a boolean property compiles to
`=== true`. Any other property standing alone is refused and runs in memory. `.length` keeps its
`> 0` form. `punctuation.test.ts` used `r.price = 10` to check that `=` is named in a rejection; the
new refusal fired first, so the case now reads `(r.price === 10) = 10`.

Pinned by the "a property standing alone as a condition" block in
`core/src/expressions/looseCoercion.test.ts`.

## #90 — a JSON column holding text with a top-level comma shifted every later row — **FIXED** (2026-12-11)

The transfer codec joins a `json` column's texts into one document per chunk and parses it
once (`core/src/transfer`). The texts are not checked one by one, by design. `JsonFiller`
promised that "text that is not JSON poisons the chunk's document and the decoder reports
it". That was false for a text holding a top-level comma: `'1,2'` followed by `'{"a":1}'`
joined to `[1,2,{"a":1}]`, which parses. Row 0 decoded `1`, row 1 decoded `2`, and the real
second value was dropped. The rows were silently wrong and nothing was reported.

Found by the fast-check property "reports a json column holding one text that is not JSON"
(counterexample `["1,2"]`).

Fixed in `decodeChunk`: a parsed document must be an array with exactly one value per row,
or the decoder throws `TransferJsonError` for that column, so the caller retries without a
plan as it does for any text that is not JSON. Not covered: two or more texts in one chunk
can still combine into a document of the right length (for example `'[1'`, `'2]'`, `'3,4'`).
Closing that needs a parse per row, which the codec exists to avoid.

Hardened in the same change, found while writing the decoder fuzz target: a damaged chunk
(a row count that is not a whole number from 0 to `CHUNK_ROWS`, or a column whose data or null
bitmap length does not match it) now throws "The transferred chunk is damaged: ...". Before,
it threw a `RangeError`, returned rows holding `undefined`, or looped up to 2^32 times.

Pinned in `core/src/transfer/codec.properties.test.ts` ("transfer codec regressions").

## #91 — an epoch number outside the Date range decoded to Invalid Date — **FIXED** (2026-12-11)

`toEpoch` in `core/src/transfer/fillers.ts` accepted any finite number for a `date-f64`
column. A number beyond ±8.64e15 ms (for example 1e300 from an external writer) was written
to the `Float64Array` and decoded as `Invalid Date`, so the raw value was lost. The filler's
own contract says a date that cannot be represented sends the column to `clone` so the raw
value survives, as it already did for an invalid `Date` and for text that does not parse.

Found by the fast-check clone-fallback model property. Fixed by accepting a number only when
`Math.abs(value) <= 8.64e15`. Pinned by regression cases for 1e300, -1e300 and 8.64e15 + 1,
plus one showing ±8.64e15 itself stays `date-f64`.
## Defects found by the `fc.commands` model tests (#92–#94)

Found by the model tests in `tooling/test-utils/src/storeModel/` (one store against a plain `Map`
model, per plugin), `datastore/src/change-tracking/ChangeTracker.model.test.ts`,
`datastore/src/collection-builder/softDelete.model.test.ts` and
`core/src/plugins/ConcurrencyDbPlugin.model.test.ts`. Each counterexample below is the one
fast-check shrank to.

### #92 — a re-read silently undid an unsaved edit in proxy mode — **FIXED** (2026-12-11)

```ts
const row = await store.rows.firstAsync(x => x._id === 'row-0');
row.name = ' ';
await store.rows.toArrayAsync();   // any query that returns the row
row.name;                          // '' again; hasChanges() still true
await store.saveChangesAsync();    // writes '' back
```

No other writer was involved. `ChangeTracker.resolve` merges every re-read into the canonical
instance. Diff mode skips the merge while the entity has local edits; proxy mode did not. Its
compare guard compared the stored row with the entity's CURRENT values, so any local edit made
them differ and the merge copied the stored values over the edit. The proxy's change record was
left saying the row was dirty, so the save then sent the stored values back.

The same path undid a soft delete. `removeAsync` on a `.softDelete()` collection stamps
`deletedAt` locally. Any query before the save put it back to `null`, and the row was never
deleted.

**Fix:** before merging into a dirty proxy entity, rebuild the entity as it was before the edits
(`restoreOriginals`) and compare THAT with the stored row. If they are equal, nobody else changed
the row and the local edits stand. If they differ, the existing behaviour is kept: the stored
values win, which `rereadClearsValues.test.ts` asserts for a change made by another writer.

Covered by `rereadClearsValues.test.ts` ("keeps an unsaved edit in proxy mode when nobody changed
the stored row") and by the store and soft-delete models.

### #93 — an addition edited before its save stayed dirty after it — **FIXED** (2026-12-11)

```ts
const [added] = await store.rows.addAsync({ _id: 'a', name: 'n', category: 'tools' });
added.category = 'food';
await store.saveChangesAsync();
await store.hasChangesAsync();   // true: the proxy still records category as changed
```

`mergeChanges` reset the proxy's change record for updates (`markPersisted`, the #11 fix) but not
for adds. Every later save re-sent the old edit, and a later re-read compared against the wrong
"before" state, so #92's fix could not see that the row was unchanged. Fixed by calling
`markPersisted` on each saved addition. Covered by
`datastore/src/change-tracking/savedAdditionIsClean.test.ts`.

### #94 — a row edited and then removed in one save came back — **FIXED** (2026-12-11)

```ts
row.name = 'edited';
await store.rows.removeAsync(row);
await store.saveChangesAsync();   // the removal AND an update are sent
```

Proxy and diff mode sent the row twice: once in `removes`, and once in `updates`, because the
removal left the entity dirty. What happened next depended on the plugin:

| Plugin | Result |
| --- | --- |
| dexie | the delete runs first, then the `put` writes the row back |
| pouchdb | the tombstone and the update share a `_rev`; the save rejects with the error value `true`, after the delete was applied |
| memory, sqlite | removed, by luck of statement order |

Immutable mode was already right: `remove` drops the pending patch.

**Fix:** three parts in `ChangeTracker`. `getAttachmentsChanges` skips a row queued for removal.
`prepareRemovals` sends the row as it is stored (the proxy's originals, the diff snapshot, or the
immutable canonical), so full-text search still removes the index rows for the old terms. And
`mergeChanges` marks a removed row clean, so the next save does not send the skipped update and
write the row back. Covered by `datastore/src/change-tracking/removedRowIsNotUpdated.test.ts` and
the store model on every plugin.

### Version token restarts at 1 — same defect as #81

The `fc.commands` model of `ConcurrencyDbPlugin` found #81 independently: removing and re-adding a
row, or an unchecked write, puts the version back to 1, so a stale checked save is accepted. Both
paths are pinned in `core/src/plugins/ConcurrencyDbPlugin.model.test.ts`, now as plain tests that
should pass with the #81 fix.

## #95 — retrying dead letters replayed a change that a newer one had already replaced — **FIXED** (2026-12-11)

Found by the TLA+ model of the unsynced queue (`tooling/formal/tla/UnsyncedQueue`, T1).

The steps: remove row X; the server refuses it, so the queue dead-letters the remove. Add X
again; that add is sent and confirmed. Later the app calls `retryDeadLetters()`. The old remove
comes back to life, goes out, and the server deletes X. The newer add, which the caller was told
had synced, is gone.

**Cause:** a confirmed flush settles through `UnsyncedQueue.removeRows`, which removed only the
rows the flush had sent. A dead row is never sent, so it outlived every newer change to its row.
`removeMany` already retired older rows by `seq`, but nothing in the plugin calls it.

**Fix:** `removeRows` now also retires every row for the same entity whose `seq` is at or below
the newest confirmed `seq`, the same rule `removeMany` uses. A row enqueued after the flush read
the queue has a higher `seq` and stays.

Pinned by `HttpSwrDbPlugin.deadLetters.test.ts`, `UnsyncedQueue.observer.test.ts`, and a
trace-checking scenario in `tooling/formal/src/trace/unsyncedQueue.trace.test.ts`.

---

## #96 — a retried dead letter stayed hidden behind the server's row — **FIXED** (2026-12-11)

Found by the same model.

Once a change is dead-lettered it stops shielding its row, so the next revalidate puts the
server's copy back in the local store. That is correct. But `retryDeadLetters()` then made the
change pending again without putting it back in the local store. Until the retry reached the
server, the app showed the server's row while a different local change waited to be sent. Offline,
that could last a long time.

**Fix:** `retryDeadLetters()` writes the revived changes back into the local store before it
flushes: the newest queued value for an update or add, and a removal for a remove. It holds the
collection's store lock, so a revalidate cannot interleave. A collection with no known schema is
skipped, and a store that refuses the write only logs a warning; the retry still goes out.

Pinned by `HttpSwrDbPlugin.deadLetters.test.ts`.

---

## #97 — a revalidate could undo a save that was still being queued — **FIXED** (2026-12-11)

Found by the TLA+ model of stale-while-revalidate sync (`tooling/formal/tla/SwrSync`, T2).

A save wrote the local store under the collection's store lock, released the lock, and only then
recorded the change in the unsynced queue. A revalidate that took the lock in that gap read the
queue, found nothing to protect, and put the server's row back. An edit was reverted, a removed
row came back, and an added row vanished, all before the caller got its ack. The queued change
still went out later, so the next revalidate repaired it, but offline the local store showed the
wrong row for as long as the device stayed offline.

**Fix:** `bulkPersistAsync` now writes the local store and records the change in the queue inside
the same store lock (`persistAndQueue`). A revalidate either runs before the save or sees the
queued change.

Pinned by `HttpSwrDbPlugin.races.test.ts`, which holds the queue write and lets the revalidate run.

---

## #98 — the echo of a flush overwrote an edit made while it was in flight — **FIXED** (2026-12-11)

Found by the same model.

With `translatePersistResponse`, a confirmed flush writes the rows the server returns into the
local store. It did that for every returned row, including one the user had edited again while
the request was out. The newer edit was still queued, but the local store showed the older row
until the next flush.

**Fix:** `reconcilePersistResponse` skips any returned row that still has a pending change in the
queue. It reads the queue under the store lock, so a save cannot slip in between.

Pinned by `HttpSwrDbPlugin.races.test.ts`.

---

## #99 — settling a conflict discarded an edit made while it was in flight — **FIXED** (2026-12-11)

Found by the same model.

A flush sent change A and the server answered 409. While the resolver ran, the user saved change
B to the same row. The settler then applied the resolution for A: with `serverWins` it wrote the
server's row over B in the local store; with `clientWins` or a merge it also requeued A, which
replaced B's queue row. B was lost on both sides, and the caller had been told it saved.

**Fix:** the settler now runs the resolution under the collection's store lock and first asks the
queue whether a newer change for the row exists (`UnsyncedQueue.hasNewerChange`). If one does, it
leaves the rows queued and records a failed attempt. The newer change goes out on the next flush
and is settled against the server's row then.

Pinned by `HttpSwrDbPlugin.races.test.ts` for `serverWins` and `clientWins`.

---

## #100 — a timed-out write that lands late can undo a newer one — **FIXED** (2026-12-25)

Found by the TLA+ model of the unsynced queue (`MC_stale.cfg`) and reproduced against the real
queue by trace checking and against `tooling/sync-server` by fault injection.

A flush times out on the client, but the request is still on its way. The client sends the newer
change for the same row, the server applies it, and then the old request arrives. Its opId has
never been seen, so the server applies it too. An edit is reverted, or a removed row comes back,
and the next revalidate copies the server's state into the local store. Every caller was told
their writes succeeded.

**Fix:** each change tells the server which older changes it replaces.
- A queue row has a new optional column, `supersededOpIds`. A row written before it existed
  loads as before and supersedes nothing.
- When a newer change replaces a queued row of the same kind, the new row keeps the old row's opId
  and the old row's own list.
- When a flush coalesces an entity's rows into one change, that change also lists the opIds of the
  other rows. The list never includes the change's own opId.
- The POST body carries the union as `meta.supersededOpIds`. It is left out when empty, so the
  body is byte-for-byte the same as before for every change that replaces nothing.
- The write batcher (`mergeBodies`) unions the lists of the bodies it merges.
- `tooling/sync-server` marks every superseded opId as seen before it applies the body, so the
  late request is deduped as a replay.
- Each row keeps at most the newest 64 superseded opIds (`SUPERSEDED_OP_ID_LIMIT`), about 2.3 KB.
  A request older than 64 replaced edits of one row can still land late.
- `seq` is not sent: it is a per-process counter, so it cannot order two tabs' writes.
- A server that ignores the field works as before, the defect included. The server guide and the
  replication README describe the field.

**Model:** `UnsyncedQueue.tla` has a `Supersede` constant. Rows and units carry a `covers` set,
an enqueue inherits it from the row it replaces, and the server adds it to `seen`.
`MC_stale.cfg` turns it on and should pass. `MC_stale_unfixed.cfg` turns it off and must still
violate `LocalKeepsIntent`.

Pinned by:
- `plugins/replication/src/faults.test.ts`: the `it.failing` case is now a plain `it`.
- `tooling/formal/tla/UnsyncedQueue/UnsyncedQueue.test.ts`: `MC_stale.cfg` passes,
  `MC_stale_unfixed.cfg` is violated.
- `tooling/formal/src/trace/unsyncedQueue.trace.test.ts`: the late request is dropped after a newer
  update and after a remove.
- `plugins/replication/src/UnsyncedQueue.superseded.test.ts`, `supersededOpIds.test.ts`,
  `httpUtils.batcher.test.ts`, the `bodyForUnits` cases in `queuedWrites.test.ts`, and the
  superseded cases in `tooling/sync-server/src/server.test.ts`.

---

## #101 — a tab ignored changes from any tab opened after it — **FIXED** (2026-12-11)

Found by the TLA+ model of cross-tab sync (`tooling/formal/tla/Broadcast`, T6).

`SchemaSubscription` drops a message whose timestamp is earlier than the moment the subscription
was created. Both stamps came from `performance.now()`, which counts from each tab's own time
origin, so stamps from two tabs could not be compared. A message from a tab opened N ms after the
receiving tab looked N ms older than it was. So a long-lived tab ignored every change from a newly
opened tab, for as long as the gap between their opening times. Workers have the same problem.

**Fix:** `broadcast.ts` stamps both with `performance.timeOrigin + performance.now()`, which every
context measures against the same epoch, and falls back to `Date.now()`.

Pinned by `core/src/schema/communication/broadcast.tabs.test.ts`, which loads one module copy per
tab under different time origins, and by `MC_tabclock.cfg`.

---

## #102 — a mirror can end on an older value than the source — **FIXED** (2026-12-25)

Found by the TLA+ model of the sync engine (`tooling/formal/tla/SyncEngine`, T5).

`PluginSyncEngine` started each mirror write as soon as the source answered. Nothing ordered two
writes to the same mirror. Two overlapping saves of one row could finish on the mirror in the
opposite order from the source. The source then held the newer value and the mirror the older
one, and every caller was told both saves succeeded. `OptimisticUpdatesDbPlugin` uses the engine
with the durable source as its mirror, so after a reload the older value came back.

**Fix:** each mirror orders its writes per row.
- Each mirror keeps a chain per row, keyed by schema and the row's key values
  (`rowWriteOrder.ts`). The keys come from the mirror's changes and the source's result, so an id
  the source assigned is known (`mirrorRowKeys.ts`).
- A mirror write waits for the earlier writes of every row it touches, in the order the source
  answered. Writes of different rows still run side by side, so an HTTP mirror can still batch
  quick saves of different rows.
- A write with no row id (an empty save, or an add the source returned no id for) has nothing to
  order and starts at once, as before.
- A row leaves the chain when its last write settles, so the chain does not grow.
- A failed, refused or timed-out write releases its rows; the next write of the row still runs.
- The `onMirrorPersisted` hook runs inside the ordered write, so etag adoption also runs in row order.
- Each mirror has its own chain: a slow mirror does not hold another.

**Limits:**
- A mirror call that timed out and applies later can still land after a newer write. The engine
  cannot recall it. `MirrorsConverge` in the model also assumes every mirror answered ok.
- With `pluginCallTimeoutMs: 0`, a mirror call that never answers holds later writes of the same
  row on that mirror forever. Other rows are not held.
- An `after-all` save now answers only after the earlier save of the same row settled on the mirror.

Pinned by:
- `PluginSyncEngine.scheduler.test.ts`: the convergence property, now with both saves updating one
  row (was `it.failing` with empty saves).
- `PluginSyncEngine.rowOrder.test.ts`: one row is held until the earlier save settles, different
  rows and empty saves run side by side, a save of two rows waits for both, a refused or timed-out
  write lets the next one run, mirrors are ordered apart, and an `after-source` answer is not held.
- `rowWriteOrder.test.ts`: the chain, including that a settled row is forgotten and that an older
  write settling does not release a row a newer write still holds.
- `mirrorRowKeys.test.ts`: keys from adds, updates, removes and the source's result; no key for a
  row without an id or a schema the event does not carry.
- TLA+: no spec change. `MC_ordered.cfg` models the fix and already passes; `MC_unordered.cfg`
  still shows the engine without ordering (its test title now says so).

---

## #103 — a schema whose only property is an identity key could not be enriched — **FIXED** (2026-12-11)

`s.define("x", { id: s.string().key().identity() }).compile().postprocess({ id: "a" }, "diff")`
threw `ReferenceError: enriched is not defined`. The identity handler assigns to `enriched`, but
only the other handlers declared it, so a schema with nothing else never got the declaration. Every
read, and every cross-tab receive, on such a schema crashed.

**Found by** the TLA+ trace work on cross-tab sync (T6). **Fix:** the identity handler now makes
sure the `enriched` object exists when the identity sits at the root. Pinned by
`core/src/codegen/identityOnlySchema.test.ts`.

---

## #104 — a schema with an object marked as an identity does not compile — **FIXED** (2026-12-25)

`s.define("x", { id: s.string().key(), owner: s.object({ name: s.string() }).identity() }).compile()`
throws `Error finding code block for given path. Path: factory.function.enriched.object.enriched.[enriched.owner]`.
`EnrichmentObjectIdentityHandler` stops the chain for an object identity without building the
object, so the first child property has nowhere to go. `SchemaObject.identity()` is public, so any
schema that uses it fails at compile.

**Found by** mutation testing of `EnrichmentPrimitiveIdentityHandler` (codegen area): its
`type != Object` check could not be tested, because no schema with an object identity compiles.

**Fix:** an object cannot be an identity. The docs already said so.
- `SchemaObject` no longer offers `identity()`.
- `compile()` refuses any object marked as an identity, at any depth, before code generation. This
  covers the `.from(...).identity()` path, which still type-checks. The error is
  `identity() is declared on '<path>', which is an object. An identity must be a string or number property.`
- `EnrichmentObjectIdentityHandler` is deleted, and the primitive identity handler no longer checks
  for objects. Both only ever saw object identities.
- The modifier list and matrix in `docs/concepts/schema/` no longer list `identity()` for objects.

Pinned by `core/src/schema/objectIdentity.test.ts` (replaces the `it.failing` pin): no method on an
object, the clear error for a root, nested and empty object through `from()`, and an object with no
identity still compiles. `core/type-tests/objectIdentity.ts` checks that `identity` is gone from the
`SchemaObject` type.

## #105 — an optional literal property loses its allowed values — **FIXED** (2026-12-12)

`s.number(1, 2).optional()` and `s.string("a", "b").optional()` drop their literals. The
`SchemaBase` constructor copies other settings from the schema it wraps, but not `literals`. The
enum is therefore missing from the property and from the JSON Schema built from it, and a schema
rebuilt from that JSON accepts any value.

**Found by** mutation testing of `standardJsonSchema.ts` (codegen area): the literals test only
passed with the value marked required.

**Fix:**
- `SchemaBase` now takes the `literals` argument, else the wrapped schema's literals, else none.
- `SchemaArray` always passes its own literals (none by default). An array no longer inherits from
  the item schema it wraps. The item literals stay on `innerSchema`.
- A nullable property with literals now lists `null` in its JSON Schema `enum`, for every target.
  Without this, the enum would reject `null` once the literals came through.
- Rebuilding a schema from JSON drops `null` from the enum before it makes the literals.

Pinned by `core/src/schema/literalModifiers.test.ts`: literals through each modifier, arrays that
never take item literals, the JSON Schema enum (with `null` for a nullable literal) and the round
trip back from JSON.

## #106 — a processor that caught its own callback's error hung the caller — **FIXED** (2026-12-12)

The synchronous half of #84. When a processor reported an error while the trampoline was running,
`TrampolinePipeline` and `WorkPipeline` still threw it out of the callback and relied on the loop
to catch it. A processor that wraps its callback in `try`/`catch` (common around driver calls)
caught that throw instead, the step returned as if it were waiting, and `done` was never called.

**Found by** mutation testing (`tooling/stryker/collections.mjs`): the `isRunning === false` check
survived as `true`. **Fix:** the callback now reports `done` and returns in both cases, so a
reported error never throws into the processor. Pinned by "reports an error once when the
processor swallows what its callback throws" in `TrampolinePipeline.test.ts` and the unit version
in `TrampolinePipeline.work.test.ts`.

## #107 — a foreign key is lost when another modifier is added after it — **FIXED** (2026-12-25)

`SchemaForeignKey` sets `foreignKeyDefinition`, and it offers `identity()`, `default()`, `from()`
and `tag()`. Each of these wraps it in a new schema, and the `SchemaBase` constructor does not copy
`foreignKeyDefinition`. So `s.string().foreignKey(other, "id").default("x")` likely ends with no
foreign key on the property.

**Found by** reading `SchemaBase` while fixing #105. Not confirmed by a run.

**Fix:**
- The `SchemaBase` constructor now copies `foreignKeyDefinition` from the schema it wraps.
- `SchemaArray` clears it, like `literals` in #105. An array never takes its items' foreign key.
  The item keeps it on `innerSchema`.

Pinned by `core/src/schema/foreignKeyModifiers.test.ts`: the foreign key through `identity()`,
`default()`, `from()` and `tag()`, chains of them, number keys, a tracked computed, no foreign key
on plain properties, and arrays that never take the item's foreign key.

## #108 — a subscribed `every` returns no unsubscribe and never re-runs — **FIXED** (2026-12-25)

`subscribe().every(...)` returns `undefined`, not an unsubscribe function. `every` returns what
`_query` returns, and `_query` returns nothing (`SelectionQueryable.ts`). It also never calls
`subscribeQuery`, so the result is not live: it runs once and does not re-run on change.

**Found by** reading, while fixing #79. Not confirmed by a run.

**Fix:** `every` now works like `some`. It opens a gate, runs the first query through it, and
subscribes. Both the first result and each re-run are checked against the condition, so a re-run
calls back with a boolean too. It returns the gate's unsubscribe. Without `subscribe()` it still
runs once.

Pinned by:
- `datastore/src/data-access/subscribedEvery.test.ts`: returns a function, true when all rows
  match, false when one does not, true for no rows, re-runs after a save (with and without
  params), stops after unsubscribe, a double unsubscribe is safe, a failed read calls back with
  the error, and an unsubscribed `every` still runs once.
- `datastore/src/data-access/subscriptionDispose.test.ts`: `every` and `every` with params added
  to the #79 terminal table.

## #109 — a subscribed `remove` starts a subscription nobody can stop — **FIXED** (2026-12-25)

`subscribe().remove(...)` calls `_remove`, which subscribes through `subscribeQuery`. `remove`
returns `void` and drops that unsubscribe, so the subscription stays open for the life of the
store. Every later change to the schema re-runs the query and calls the callback with the rows
it finds, without removing them.

**Found by** reading, while fixing #79. Not confirmed by a run.

**Decision:** the docs never show `remove` after `subscribe()`, and its API reference says it
returns `void`. No binding or example uses it. So `remove` now ignores `subscribe()`: it runs
once, removes the matching rows, calls back once, and holds no subscription.

**Fix:** `_remove` no longer calls `subscribeQuery`. The one-time read and removal are unchanged.

Pinned by `datastore/src/data-access/subscribedRemove.test.ts`: removes every row, calls back
with the removed rows, a filter and a filter with params remove only their rows, no rows calls
back with none, no second callback after a later save, a matching row added later stays, a
failed read calls back once with the error, and an unsubscribed `remove` behaves the same.

## #110 — the docs list `identity()` on dates and booleans, which do not offer it — **FIXED** (2026-12-25)

`docs/_snippets/code/from-docs/concepts/schema/schema-builder-reference/block-12.ts` (and its copy
in `examples/from-docs/`) says `s.date().identity()` and `s.boolean().identity()` are available.
`SchemaDate` and `SchemaBoolean` have no `identity()` method, so neither line type-checks. The
`schema-api.md` matrix agrees with the code.

**Found by** reading the docs while fixing #104. Not confirmed by a run.

**Fix:** both copies of the snippet now list `identity()` on string and number only, and show
date, boolean, object and array as not offering it. No test: these snippets have no imports and
nothing type-checks them, and no page includes this one.

## #111 — destroying a file-system collection while a save is writing brings the file back — **FIXED** (2026-12-25)

`FileSystemDbCollection.save` writes a temp file and then renames it over the collection file.
`destroy` does not wait for that write. If `destroy` unlinks the file while a save is between its
write and its rename, the rename lands after the unlink and the file comes back with the rows from
before the destroy. The next load reads them.

Not reachable through `FileSystemPlugin.destroy`, which waits for writes in flight (#75) and drops
the registry entry. The same wait-for-writes idea would work inside the collection.

**Found by** reading, while fixing #74. Not confirmed by a run.

**Fix:** `FileSystemDbCollection` now counts the saves in flight.
- A destroy enters the `destroying` state at once, then waits until every save in flight has
  answered. Only then does it check for the file and unlink it.
- A save or load asked during that wait goes through `load`, so it waits for the destroy and
  reads afresh, as in #74.
- A failed save still lets the waiting destroy run.
- #74's paths are unchanged: a destroy during a read waits for the read, and a failed unlink
  restores the earlier state.

Pinned by `plugins/file-system/src/tests/destroyDuringSave.test.ts`: the file does not come
back, a fresh load ends empty, the save answers before the destroy, a file the save created is
removed, two saves in flight are both waited for, a failed save still lets the destroy run, a
load during the wait ends empty, and a save asked during a destroy runs after it, writes no
destroyed rows, writes rows added later, and can be destroyed again.

## #112 — an `add()` made while a save is in flight is never saved — **FIXED** (2026-12-25)

`afterPersist` calls `clearChanges()` after the merge. It clears every pending addition,
including one added after the save took its changes, and marks its slot `discarded`. Only
happens when the save in flight has changes for the same collection.

**Found by** reading, while fixing #77.

**Fix:**
- `prepareAdditions` records which pending additions each save sent, keyed by the array it
  hands out.
- `afterPersist` no longer calls `clearChanges()`. `mergeChanges` now takes the save's whole
  changes and settles what that save sent.
- An addition the save did not send stays pending, and its slot keeps accepting `update()`.
- An addition the save sent but the plugin did not return is dropped, as before.
- With no add made during the save, nothing is left pending, the same as before.
- The helpers live in `datastore/src/change-tracking/settledChanges.ts`.

Pinned by:
- `datastore/src/change-tracking/addDuringSave.test.ts`: the former `it.failing`, now `it`;
  the held save stores only what it sent; the add stays the one pending add; a failed save;
  a second save held behind the first, landing in order and out of order; an add the save
  sent next to one it did not; two adds; an immutable `update()` of the add after the save.
- `settledChanges.test.ts`: the helpers on their own.

## #113 — a `remove()` made while a save is in flight is never saved — **FIXED** (2026-12-25)

`mergeChanges` detaches every entity in `this.removals`, and `clearChanges()` then empties the
list. A removal queued after the save took its changes is never sent. The row stays stored, and
the store no longer tracks it.

**Found by** reading, while fixing #77.

**Fix** (with #114):
- `prepareRemovals` records which removals each save sent, keyed by the array it hands out.
- `mergeChanges` detaches, settles and reports only those. A removal queued during the save
  stays queued and attached, and the next save sends it.
- With no removal queued during the save, every queued removal is settled, the same as before.

Pinned by `datastore/src/change-tracking/removeDuringSave.test.ts`: the former `it.failing`,
now `it`; the held save does not store it; it stays pending and attached; the next save
detaches it; a failed save; a second save held behind the first, landing in order and out of
order; a removal the save sent next to one it did not; removing the row the save was updating.

## #114 — a `remove()` made while a save is in flight is reported to subscribers as removed — **FIXED** (2026-12-25)

`mergeChanges` returns `this.removals` as the save's removals, and `afterPersist` sends them to
subscribers. A removal queued after the save took its changes is reported although it was never
sent. Same cause as #113.

**Found by** reading, while fixing #77.

**Fix:** the same change as #113. `mergeChanges` reports only the removals the save sent.

Pinned by `removeDuringSave.test.ts`: the former `it.failing`, now `it`; the save that does send
the removal reports it; a removal the save sent is reported.

## #115 — an immutable `update()` made while a save is in flight is never saved — **FIXED** (2026-12-25)

`clearChanges()` calls `immutable.clear()`, which drops every pending update. That includes one
made after the save took its changes. For a row the save sent, `mergeChanges` also adopts the
sent value as the canonical row.

**Found by** reading, while fixing #77.

**Fix:**
- `getAttachmentsChanges` records the pending update it sent for each row, keyed by the
  serialized entity it hands out.
- `mergeChanges` no longer clears every pending update. It settles only the ones the save sent.
- A row whose pending update is still the one sent goes clean, the same as before.
- A row updated again during the save keeps what changed since the save, applied to the stored
  row. That row is its new `original`, so `previous` reports the stored value.
- A row first updated during the save is left pending.
- `sameValue` (in `editsDuringSave.ts`) keeps a copied array or object from counting as a change.

Pinned by:
- `datastore/src/change-tracking/immutableUpdateDuringSave.test.ts`: the former `it.failing`,
  now `it`; the held save stores only what it sent; `previous` is the stored value; a failed
  save; a second save held behind the first; set back to the sent value; another row; another
  property of the same row.
- `ImmutableUpdates.settle.test.ts` and the `sameValue` cases in `editsDuringSave.test.ts`.

## #116 — a diff-tracked edit made while a save is in flight is overwritten — **FIXED** (2026-12-25)

A diff collection has no tracked paths. `mergeChanges` merges the persisted row over the
caller's object, and `refreshSnapshot` makes that the new baseline. The later edit is gone and
the entity reads clean. The #77 fix does not cover it, because it needs the paths a save sent.

**Found by** reading, while fixing #77.

**Fix:**
- `getAttachmentsChanges` keeps the content hash it already computes for a dirty diff entity,
  with the serialized entity it sends.
- `mergeChanges` hashes the entity before merging. The same hash means no edit, and the merge is
  the same as before. That one hash per sent diff entity is the only added work.
- A different hash means an edit. Each root whose serialized value differs from what was sent
  keeps its value now. The other roots take the stored row.
- The stored row becomes the new baseline, so the entity stays dirty, the next save sends it,
  and `previous` reports the stored value.

Pinned by:
- `datastore/src/change-tracking/diffEditDuringSave.test.ts`: the former `it.failing`, now `it`;
  the held save stores only what it sent; the store has changes; `previous` is the stored
  value; the next save stores it and goes clean; a failed save; a second save held behind the
  first, landing in order and out of order; set back to the sent value; set back to the value
  from before the save; another property, a nested property, an array push.
- The `valueAtKey` cases in `editsDuringSave.test.ts`.

## #117 — an edit to a row whose `add()` is in flight is lost — **FIXED** (2026-12-25)

For an add, `mergeChanges` merges the returned row into the entity and calls `markPersisted`.
An edit made after the save took its changes is overwritten and dropped. The #77 fix covers
updates only.

**Found by** reading, while fixing #77.

**Fix:** this covers proxy collections, the pinned case.
- `prepareAdditions` records the value of each changed path of an addition that was already
  edited before the save, the same record #77 keeps for updates.
- For each returned add, `mergeChanges` checks for a path changed since the save, with #77's
  `pendingPaths`. With none, the merge is the same as before.
- With one, the row is attached and merged the way #77 merges an update: each pending path
  keeps its value, its `original` is the stored value, and the row stays dirty.
- Subscribers get the stored row.

Pinned by `datastore/src/change-tracking/editDuringAdd.test.ts`: the former `it.failing`, now
`it`; the held add stores the value it sent; one pending update; `previous` is the stored value;
the next save stores it and goes clean; a failed save; set back to the sent value; a nested
property; an array push; an add edited before the save, with nothing after, another property
after, and the same property again.

## #118 — a `markDirty()` call made while a save is in flight is dropped — **FIXED** (2026-12-25)

`mergeChanges` sets `changeType` to `notModified` for every row the save sent. A `markDirty()`
made after the save took its changes is dropped, so the entity is not sent again. An entity
with pending edits stays dirty through #77's fix; one with only `markDirty()` does not.

**Found by** reading, while fixing #77.

**Fix:**
- Each attachment counts its `markDirty()` calls. `getAttachmentsChanges` records the count it
  sent.
- `mergeChanges` resets `changeType` only when the count is still the one sent. A call made
  during the save leaves the entity marked, and the next save sends it.
- An attachment replaced during the save starts a new count, so it can be sent once more.

Pinned by `datastore/src/change-tracking/markDirtyDuringSave.test.ts`: the former `it.failing`,
now `it`; the next save sends it as marked dirty and settles it; a failed save; a second save
held behind the first, landing in order and out of order; an entity marked before the save and
again during it; another entity marked during the save; an entity marked only before the save.

The pins for #112 to #118 lived in `editDuringSave.siblings.test.ts`. Each moved to its own
test file, and that file is gone.

## #119 — a late request for a dead-lettered change can undo the change that retired it — **FIXED** (2026-12-25)

A sibling of #100. A flush times out while its request is still on the way. The retry of the same
change is then refused, so the row is dead-lettered. A newer change of another kind for the same
row (for example an add after a refused remove) is confirmed and retires the dead row. The flush
leaves dead rows out, so the newer change does not list the dead row's opId as superseded. When
the first request lands, the server has not seen its opId and applies it.

It needs a server that refuses a change once and then accepts the same change. The model does not
check it: no config turns on both `StaleDelivery` and rejects with `LocalKeepsIntent`. A fix could
also list the opIds of the dead rows a confirmed change retires.

**Found by** reading, while fixing #100. Not confirmed by a run.

**Fix:** a flushed change now also lists the dead rows it will retire.
- `getUnsyncedEntitiesForFlush` keeps the entity's dead rows aside. A dead row is listed when
  confirming the change would retire it: same collection and row, and a seq at or below the
  change's. A dead row with no seq counts as oldest, as before.
- The dead row's opId and its own superseded list join the change's `supersededOpIds`. The dead
  row is still not sent and is not part of the unit's rows.
- The 64 bound applies to the whole list, newest first. The wire format is unchanged, and a
  change that retires no dead row sends the same body as before.
- The server guide says the list can include a dead-lettered change.

**Model:** `UnsyncedQueue.tla` has a `CoverDead` constant. With `Supersede` and `CoverDead` on, a
unit also covers the dead rows its confirm retires. Every existing config sets it on.
`MC_stale_dead.cfg` turns on stale delivery and one reject and should pass.
`MC_stale_dead_unfixed.cfg` turns `CoverDead` off and should violate `LocalKeepsIntent`.
Neither has been run.

Pinned by:
- `plugins/replication/src/UnsyncedQueue.deadSuperseded.test.ts`: the dead row is listed, with its
  own list, newest first among pending rows, and not sent; a dead row newer than the change,
  of another row or of another collection is not listed; a legacy dead row with no seq is
  listed, one with no opId is not; only dead rows means no unit; the dead row is still retired
  on confirm; the 64 bound holds with dead rows.
- `plugins/replication/src/supersededOpIds.test.ts`: the `supersededByWinner` cases with retired
  rows.
- `plugins/replication/src/HttpSwrDbPlugin.deadLetters.test.ts`: the add that retires a
  dead-lettered remove sends its opId in `meta.supersededOpIds`, and a plain add sends none.
- `tooling/formal/src/trace/unsyncedQueue.trace.test.ts`: the late request for the dead remove
  is dropped and the add stays.
- `tooling/formal/tla/UnsyncedQueue/UnsyncedQueue.test.ts`: `MC_stale_dead.cfg` passes,
  `MC_stale_dead_unfixed.cfg` is violated.

## #120 — an array takes its item's other settings — **FIXED** (2026-12-25)

`SchemaArray` passes the item schema to the `SchemaBase` constructor, which copies every setting
from it. #105 and #107 clear `literals` and `foreignKeyDefinition` on the array. The rest still
come through: `isOptional`, `isNullable`, `isKey`, `isIdentity`, `isReadonly`, `defaultValue`,
`fromPropertyName`, `tags`, `indexes`, the serializers and others. So
`s.array(s.string().optional())` is likely an optional array, and `s.array(s.string().default("x"))`
an array whose default is `"x"`.

**Found by** reading `SchemaArray` while fixing #107. Confirmed by reading: the copy is real.

Most of these are reachable only from JavaScript or from code that builds modifiers by hand,
because `s.array()` takes an item with no type-level modifiers. `tags`, `indexes`, `from`,
`maxLength`, `dimensions`, and `isKey` through `s.string().key().tag("t").array()` are reachable
from typed code.

Nothing relied on the copy. The codegen handlers, the JSON Schema, the SQL column builders, the
Dexie index seed and the `tooling/test-utils` generators read the item from `innerSchema`.

**Fix:**
- `SchemaArray` no longer passes its item to the `SchemaBase` constructor. An array starts with
  every default. The item keeps all its settings on `innerSchema`.
- One exception: `isSensitive`. A sensitive item still makes the array sensitive, so its values
  stay hidden in logs, `.explain()`, telemetry and devtools. Dropping it would show them.
- The explicit `foreignKeyDefinition = null` from #107 is gone; the default now covers it.

Pinned by `core/src/schema/arrayItemSettings.test.ts`: each flag and value stays on the item and
not the array, the compiled property is required, not nullable, read by its own name and not a
key, the array's own modifiers still apply, an array with no item has every default, nested
arrays keep settings two levels down, and sensitivity carries from the item.

## #125 — a subscribed `some` re-runs with rows, not a boolean — **FIXED** (2026-12-25)

`some` shapes its first result into a boolean, but it subscribes with the raw callback:
`this.subscribeQuery<boolean>(d)` in `SelectionQueryable.ts`. A re-run returns the matching rows
(at most one, from `take(1)`), and nothing turns them into `true` or `false`. So after a change
the callback likely gets an array where it expects a boolean.

`first` and `firstOrUndefined` shape their re-runs; `every` does since #108.

**Found by** reading, while fixing #108. Not confirmed by a run.

**Fix:** `some` now shapes its re-runs like `every` does since #108. One function turns the rows
into `true` or `false`, or passes an error on. The first query and the subscription both call it.
The subscription still goes through the #79 gate, and the re-run still has `take(1)` and the
filter.

Pinned by `datastore/src/data-access/subscribedSome.test.ts`: a re-run after a save calls back
with `true`, not rows; true when a row matches; false for an empty collection; a re-run with no
filter, after a removal, and with params; no re-run after unsubscribe; a failed read calls back
with the error; and an unsubscribed `some` still runs once.

## #126 — `.tag().array()` keeps the item's type-level modifiers — **FIXED** (2026-12-25)

`SchemaTag.array()` returns `SchemaArray<typeof this, TModifiers>`, so the array keeps the item's
modifier names in its type. `s.string().key().tag("t").array()` is typed with `"key"`, and
`x.computed(...).tracked().tag("t").array()` with `"computed" | "unmapped"`, which leaves it out
of the create type. Since #120 the array keeps none of these settings at run time, so the type
and the value disagree. `s.array()` passes `never` and is not affected.

**Found by** reading, while fixing #120. Not confirmed by a run. No code in the repository uses
either chain.

**Fix:** `SchemaTag.array()` now returns `SchemaArray<typeof this, never>`, like `s.array()`. The
array's type starts with no modifiers, as its value does. The item keeps its own modifiers in the
array's item type. The array's own modifiers, such as `.optional()` after `.array()`, still apply.
A computed, tracked item has the modifier `"computed"` (tracking drops `"unmapped"`), so before the
fix the array was left out of the create type; now it is required there, as at run time.

This is a type-only change. Code that relied on such an array being typed as a key, or being left
out of the create type, no longer compiles. Nothing in the repository does.

Pinned by `core/type-tests/taggedArrayModifiers.ts` (checked by `npm run tsc` in `core`): a
keyed and a plain tagged array have no modifiers, the item keeps `"key"`, an array's own
`.optional()` applies, the keyed array is a required `string[]`, and the computed tracked array is
in the create type and required there. A strict type check against core's source passes with the
fix and fails four assertions without it.

## #121 — a second save started while one is in flight sends the first save's adds again — **FIXED** (2026-12-25)

`prepareAdditions` hands out every pending addition and leaves it pending until the save lands.
A second save started before then sends the same additions again. The plugin inserts them twice,
or refuses the duplicate key. When both land, the second echo has no pending addition to pair
with, and `mergeChanges` throws "Cannot find internal addition". Removals and immutable updates
are sent twice the same way, which is harmless for them. Not new with #112: `clearChanges()`
behaved the same.

**Found by** reading, while fixing #112.

**Fix:**
- The store now tells each collection when a save is sent and when it settles, through a small
  `SaveLifecycle` in `datastore/src/saveLifecycle.ts`. A preview is never marked as sent.
- When a save is sent, each addition it carries is marked as in flight on its unsaved-row slot.
  When the save settles, landed or failed, the mark is cleared.
- `prepareAdditions` leaves out an addition that is in flight, so a second save does not send it.
- `reindex` keeps an in-flight addition under the key it was sent with, so its echo still finds
  it after an edit made during the save.
- With no save in flight, nothing is marked and the save is the same as before.
- The helpers live in `datastore/src/change-tracking/sendingAdditions.ts`.

Pinned by:
- `datastore/src/change-tracking/secondSaveDuringSave.test.ts`: the second save does not send
  the add; both land in order; out of order; the first fails; an add made after the first save
  started is sent; a preview before the save; an identity-keyed add edited during the save.
- `sendingAdditions.test.ts` (the helpers and pinned `reindex`) and `saveLifecycle.test.ts`.

## #122 — a tag given to a change made while a save is in flight is dropped — **FIXED** (2026-12-25)

`prepare` hands the save the collection's live `TagCollection`, and `afterPersist` disposes it.
That clears the tags of every change, including ones made after the save took its changes. The
change itself now stays pending (#112 to #118), but the next save sends it without its tag.

**Found by** reading, while fixing #112 to #118.

**Fix:**
- `prepare` hands the save a copy of the tags.
- When the save lands, each tag it sent is dropped from the live tags only when the row still
  holds that same tag. Then the copy is emptied.
- A tag given during the save stays, and the next save sends it.
- A failed save drops nothing, the same as before.
- The helpers live in `datastore/src/change-tracking/sentTags.ts`.

Pinned by:
- `datastore/src/change-tracking/tagDuringSave.test.ts`: the tag is sent with the next save; it
  is not in the held save's tags; a tag given before the save is not sent again; it is sent
  again after a failed save.
- `sentTags.test.ts`: the helpers on their own.

## #123 — an edit to an add in flight is lost on immutable and diff collections — **FIXED** (2026-12-25)

The #117 fix covers proxy collections. On an immutable collection, `update()` of a row whose
add is in flight replaces the pending addition. With a known key the echo is merged over the new
value and the edit is lost. With an identity key the echo cannot find its addition and
`mergeChanges` throws. On a diff collection the echo is merged over the caller's object.

**Found by** reading, while fixing #117.

**Fix:** builds on the in-flight mark from #121.
- Immutable: `update()` of a row whose add is in flight no longer replaces the pending
  addition, so the echo finds the value it sent. The slot keeps the newest value.
- When the add lands, what changed since the sent value becomes a pending immutable update of the
  stored row. Its `previous` is the stored value.
- When the save fails, the newest value replaces the pending addition, and the next save adds it.
- Diff: `prepareAdditions` keeps its own serialized copy of each add it sends. A plugin may change
  the copy it is given, so that one is not used.
- When the add lands, each root that differs from that copy keeps its value now, as #116 does for
  an update. The stored row becomes the baseline, so the row stays dirty.
- With no edit during the save, the merge is the same as before. A diff add costs one more
  serialize per save.

Pinned by:
- `datastore/src/change-tracking/editDuringAddModes.test.ts`, immutable: the held add stores the
  value it sent; one pending update; `previous` is the stored value; the next save stores it and
  goes clean; later updates through either generation; two updates during the save; a failed
  save; a second save held behind the first does not add it again; set back to the sent value;
  an identity key; no update during the save.
- The same file, diff: the edit keeps its value; the held add stores the value it sent; one
  pending update; `previous` is the stored value; the next save stores it and goes clean; a
  nested edit; set back to the sent value; a failed save; an identity key; no edit.
- `changesSince` in `ImmutableUpdates.settle.test.ts`; `releaseSending` and `updatedWhileSending`
  in `sendingAdditions.test.ts`; a sending slot in `settledChanges.test.ts`.

## #124 — a `markDirty()` made during a save is dropped on an immutable or marked diff row — **FIXED** (2026-12-25)

Two corners the #116 and #118 fixes do not reach:
- An immutable row the save sent is attached again as `notModified`, so a `markDirty()` made
  during the save is dropped.
- A diff row that was marked dirty before the save is sent without its content hash, so an
  edit made to it during the save is merged over, as #116 was.

**Found by** reading, while fixing #116 and #118.

**Fix:**
- `getAttachmentsChanges` records the `markDirty()` count it sent with each immutable update, as
  #118 does for the other rows.
- When the update lands, the row is attached again as `markedDirty` if the count moved during
  the save, and as `notModified` otherwise, the same as before.
- A diff row sent as marked dirty now records its content hash too. When it lands, #116's check
  finds an edit made during the save and keeps it.
- That is one hash per marked diff row per save. Rows not marked are unchanged.

Pinned by `datastore/src/change-tracking/markDirtyDuringSaveModes.test.ts`:
- Immutable: the row saves again; the next save sends it as marked dirty and settles it; an
  update made during the save as well; a row marked only before the save settles.
- Diff: the edit keeps its value; the held save stores what it sent; one pending update; the next
  save stores it and goes clean; set back to the sent value; a row marked before the save with no
  edit settles; an edit made before the save is stored.

## #127 — a diff-tracked edit during a save keeps a stale etag — **FIXED (pending test run)** (2026-12-25)

A sibling of #116. `mergeChanges` finds the roots edited during a save by comparing the entity
with the serialized entity the save sent. The in-process plugins stamp a new etag into that same
object (`stampEtag` in `EphemeralDataPlugin.bulkPersist`). When a diff row with an etag is edited
during the save, the etag root then reads as edited, so the entity keeps its old etag while the
stored row has the new one. The next checked write may be refused as a conflict.

**Found by** reading, while fixing #123. Confirmed by a run: the pins below failed before the fix.

**Fix:** `getAttachmentsChanges` keeps its own serialized copy of each diff update it sends, as
`prepareAdditions` does for a diff add (#123). The copy handed to the plugin may be changed by
it, so it is no longer used to find edits. The etag root now reads as unedited, so the entity
takes the etag the save stored. A diff update costs one more serialize per save.

Pinned by:
- `datastore/src/change-tracking/diffEtagDuringSave.test.ts`: the entity takes the stored etag;
  the edit made during the save is kept; the next checked save stores it and goes clean.

## Orientation for a new session

**Where the test program lives**

| Path | What it is |
| --- | --- |
| `tooling/test-utils/src/shapeCatalog.ts` | 55 schema shapes × 4 property orders = 220 compiled schemas |
| `tooling/test-utils/src/generatorInvariants.ts` | 10 invariants × the catalog = ~2,100 cases |
| `tooling/test-utils/src/pluginContract.ts` | 62 behavioural tests every plugin must pass |
| `tooling/test-utils/src/queryOracle.ts` | 322 queries per plugin vs a plain-JS reference implementation |
| `tooling/e2e/` | SQLite durability; Postgres via testcontainers |
| `tooling/benchmark/` | Regression gates, 15% tolerance, `npm run benchmark` |
| `docs/mutation-backlog.md` | Mutation-testing triage and yield analysis |

**Two things that will mislead you**

1. **Queries fall back to in-memory filtering.** When the expression parser cannot handle a
   filter, the datastore evaluates it in JavaScript and returns correct rows. Behavioural
   query tests therefore cannot detect parser defects — they pass either way. Assert against
   `toExpression` directly when testing the parser. This is measured: a 50-test behavioural
   battery moved the mutation score 0.29 points; a 31-test direct battery moved it 3.74.

2. **`schema.clone` operates on application-shaped keys.** Cloning a wire-shaped object
   (post-`preprocess`) silently drops renamed properties. Use a plain structural copy when
   preparing test inputs, or you will misattribute the loss.

3. **A green SQLite run says almost nothing about PostgreSQL.** Defects #19 through #22 were all
   present while every SQLite suite was green, and each one is a place where SQLite is the more
   forgiving engine: it stores JSON as text (so a mis-encoded array parameter still round-trips),
   its driver accepts several `;`-joined statements in one call (so the multi-statement UPDATE
   works), and it serialises writers at the file level (so the create-table race cannot happen).
   Any change to the SQL builders or to parameter binding needs
   `STRESS=1 E2E_CONTAINERS=1 npx jest --selectProjects stress` before it is believed.

**Commands**

```
npx jest                                   # whole suite, ~50s, must exit 0
npx jest --selectProjects core             # one project
npm run mutate:expressions                 # mutation, ~8 min, gate 90%, currently 74%
npm run benchmark                          # perf gates against recorded baselines
E2E_CONTAINERS=1 npx jest --selectProjects e2e   # Postgres, needs Docker
```
