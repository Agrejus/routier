---
title: Attachments and Dirty Tracking
description: "Inspect a collection's change tracking set. Force items dirty, choose what the next save includes, and move tracked items between DataStore instances."
---

## Attachments and Dirty Tracking

Goal: Understand how to inspect and control the internal change tracking set for a collection, force-mark items dirty, and transfer tracking metadata across `DataStore` instances.

### When to use

- You need to persist an entity even if no properties changed (force dirty)
- You want to include/exclude specific entities from the next save
- You run multiple `DataStore` instances and need to transfer the tracked set between them

### Key ideas

- **Attachments collection**: Each collection exposes an attachments helper for interacting with the change-tracked set
- **Dirty state**: Use `getChangeType(entity)` to inspect state and `markDirty(entity)` to force persistence
- **Add/Remove**: Use `set(...entities)` and `remove(entity)` to manage which entities are tracked
- **Transfer**: Move attachments between `DataStore` instances to keep tracking metadata in sync

### Example

<<< @/_snippets/code/from-docs/guides/attachments/block-1.ts

### Notes

- `markDirty` is useful when a plugin requires an update write even if values are identical
- Transferring attachments works best when both contexts reference the same physical database/plugin config

## Related

- **[Change Tracking](/concepts/change-tracking)** — how change tracking works
- **[State Management](/guides/state-management)** — patterns for working with collections and saves
