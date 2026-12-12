---
title: Lifecycle Charts
description: "State charts for queued changes, plugin lifecycle, change tracking, live queries, SQLite connections and file-system loads, drawn from the tests."
---

# Lifecycle Charts

Routier draws six parts of its behavior as state charts. Each chart lists the states a part can be in and the events that move it between them.

The charts are test assets. They live in `tooling/formal/charts/`, one file per chart, and are written for [XState](https://stately.ai/docs/xstate) 5. Production code never imports XState.

## How the tests use the charts

1. The XState graph tools find the shortest path to each state.
2. The test helper extends that path with every transition out of the state, and with every transition that can follow it.
3. Each path becomes one Jest test. An adapter fires each event at the real code.
4. After each event, the adapter checks that the real code is in the state the chart names.

A test fails when the code lands in a state the chart does not allow. A catalog test fails when a transition is in no generated path, or when a state cannot be reached.

The diagrams below come from the same charts. A test compares each diagram on this page with the text generated from its chart, so a chart and its drawing cannot drift apart.

## The charts

| Chart | Code it describes | Tests |
| --- | --- | --- |
| [Queued change](#queued-change) | `plugins/replication/src/UnsyncedQueue.ts` | over a memory store and a Dexie store |
| [Plugin lifecycle](#plugin-lifecycle) | `IDbPlugin` in `core/src/plugins/types.ts` | memory, SQLite, file-system and Dexie plugins |
| [Entity change tracking](#entity-change-tracking) | `datastore/src/change-tracking/ChangeTracker.ts` | a proxy collection over a memory plugin |
| [Live query subscription](#live-query-subscription) | `datastore/src/data-access/DataBridge.ts` | a live `toArray` query and the Vue `useQuery` binding |
| [Kept SQLite connection](#kept-sqlite-connection) | `plugins/sqlite/src/connections.ts` | the read lane of a writer and reader pair |
| [File-system load](#file-system-load) | `plugins/file-system/src/FileSystemDbCollection.ts` | one collection file |

## Queued change

One local change in the replication queue, from enqueue until the server confirms it.

- `sending` means a flush has read the change and a request is out.
- `superseded` means a newer local edit replaced the row while the request was out. Settling the old request leaves the newer edit queued.
- `retired` means a newer change for the same entity was confirmed, which retires this older one.

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> queued: ENQUEUE
    queued --> queued: EDIT
    queued --> sending: FLUSH
    queued --> retired: RETIRE
    sending --> confirmed: CONFIRM
    sending --> retrying: FAIL
    sending --> deadLettered: REJECT
    sending --> superseded: EDIT
    superseded --> superseded: EDIT
    superseded --> queued: CONFIRM
    superseded --> queued: FAIL
    superseded --> queued: REJECT
    retrying --> sending: FLUSH
    retrying --> queued: EDIT
    retrying --> retired: RETIRE
    deadLettered --> queued: REVIVE
    deadLettered --> queued: EDIT
    deadLettered --> retired: RETIRE
    confirmed --> [*]
    retired --> [*]
```

## Plugin lifecycle

One storage plugin, from creation through `destroy`.

- `busy` means a write has started and has not finished.
- `destroy` deletes the database. A destroy during a write wins: once both finish, the database is empty.
- A plugin stays usable after `destroy`. The next write creates a new, empty database.

```mermaid
stateDiagram-v2
    [*] --> created
    created --> ready: WRITE
    created --> busy: START_WRITE
    created --> destroyed: DESTROY
    ready --> ready: WRITE
    ready --> busy: START_WRITE
    ready --> destroyed: DESTROY
    busy --> ready: SETTLE
    busy --> destroyed: DESTROY
    destroyed --> ready: WRITE
    destroyed --> destroyed: DESTROY
```

## Entity change tracking

One entity in a proxy collection, from `add()` through `saveChanges()` and removal.

- A failed save keeps every pending change, so the next save sends it again.
- `editedWhileSaving` means you changed the entity while a save was out. Known defect #77: that edit is lost when the save finishes.
- Once a removal is saved, the entity is no longer tracked. Editing the old reference changes nothing in the database.

```mermaid
stateDiagram-v2
    [*] --> untracked
    untracked --> added: ADD
    added --> added: EDIT
    added --> savingAdd: SAVE
    savingAdd --> clean: SAVED
    savingAdd --> added: SAVE_FAILED
    clean --> dirty: EDIT
    clean --> removed: REMOVE
    dirty --> dirty: EDIT
    dirty --> saving: SAVE
    dirty --> removed: REMOVE
    saving --> clean: SAVED
    saving --> dirty: SAVE_FAILED
    saving --> editedWhileSaving: EDIT
    editedWhileSaving --> dirty: SAVED
    editedWhileSaving --> dirty: SAVE_FAILED
    removed --> savingRemoval: SAVE
    savingRemoval --> deleted: SAVED
    savingRemoval --> removed: SAVE_FAILED
    deleted --> deleted: EDIT
```

## Live query subscription

One live query, from `subscribe()` until you unsubscribe.

- `loading` and `recomputing` mean a query is out and its result has not arrived.
- `abandoned` means you unsubscribed while a query was out. When that result arrives, your callback must not run.
- Known defect #79: a first result that arrives after you unsubscribe still reaches the callback. The framework bindings drop it.

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> loading: SUBSCRIBE
    loading --> live: RESOLVE
    loading --> abandoned: DISPOSE
    live --> recomputing: CHANGE
    live --> disposed: DISPOSE
    recomputing --> live: RESOLVE
    recomputing --> abandoned: DISPOSE
    abandoned --> disposed: RESOLVE
    disposed --> disposed: CHANGE
```

## Kept SQLite connection

One kept connection of the SQLite plugin. It closes after it sits idle for `IDLE_CLOSE_MS` (1 second).

- `draining` means the connection was closed while work was still running on it.
- `closing` means the connection's close has started and has not finished. A new use in that state opens a new connection. It never reuses the closing one.

```mermaid
stateDiagram-v2
    [*] --> closed
    closed --> opening: USE
    closed --> closed: CLOSE
    opening --> open: OPENED
    opening --> closed: OPEN_FAILED
    open --> idle: FINISH
    open --> idle: FAIL
    open --> draining: CLOSE
    idle --> open: USE
    idle --> closing: IDLE_TIMEOUT
    idle --> closing: CLOSE
    closing --> closed: CLOSED
    closing --> opening: USE
    draining --> closing: FINISH
```

## File-system load

The `loadState` of one file-system collection. The collection reads its file once, and loads that arrive during the read wait for it.

- A failed read leaves the collection unloaded, so the next load reads the file again.
- `empty` means the collection loaded with no file on disk.
- Known defect #74: a destroy during a read lets the read put the destroyed rows back.

```mermaid
stateDiagram-v2
    [*] --> unloaded
    unloaded --> loading: LOAD
    unloaded --> destroyed: DESTROY
    loading --> loading: LOAD
    loading --> loaded: READ_OK
    loading --> unloaded: READ_FAIL
    loading --> destroyed: DESTROY
    loaded --> loaded: LOAD
    loaded --> destroyed: DESTROY
    destroyed --> empty: LOAD
    empty --> empty: LOAD
    empty --> empty: DESTROY
```

## Changing a chart

1. Edit the chart in `tooling/formal/charts/`.
2. Run `npx jest --selectProjects formal`. The catalog test fails and prints the new diagram.
3. Paste the new diagram into this page.
4. Run the chart's own tests, the `*.chart.test.ts` files next to the code it describes.
