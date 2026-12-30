---
title: Routier 1.0
description: Routier 1.0 is out. Every public package is now at 1.0.0, with stable APIs, new verification work and the defects it found fixed.
---

# Routier 1.0

Routier 1.0 is out. Every public `@routier/*` package is now at version 1.0.0.

## What 1.0 means for you

- **Stable APIs.** Routier follows semantic versioning. A breaking change comes only in a new major version.
- **One version for every package.** Each package that depends on another `@routier/*` package needs 1.0.0 or later of it.
- **Ready for production.** Routier is no longer a release candidate.

## How we tested it

Before 1.0, we checked Routier with more than unit tests:

| Method | What it checks |
| --- | --- |
| TLA+ models, checked with TLC | Sync, replication, optimistic concurrency, cache invalidation, broadcast, write batching, view writes and the unsynced queue |
| Statecharts | The lifecycles of change tracking, subscriptions, plugins, queued changes, kept connections and file-system loads |
| Property tests | Many generated inputs against a small model of the expected result |
| Fuzzing | The query expression parser and the data decoders |
| Mutation testing | That the tests fail when the code changes |

This work found 127 defects. All 127 are fixed, and a test pins each fix.

## Upgrade from a release candidate

Most apps upgrade by changing every `@routier/*` version to `^1.0.0`. Check these breaking changes first:

- **`s.object({...}).identity()` is removed.** An identity must be a string or number property. A schema that used it never compiled.
- **`.tag().array()` types the array with no modifiers.** It no longer keeps the item's `key` or `computed` in its type.
- **`__version` is now text.** `ConcurrencyDbPlugin` writes a random 21-character token on every add and update. The runtime must provide `crypto.getRandomValues`.

If you use `ConcurrencyDbPlugin` with PostgreSQL, PGlite or MySQL, convert each existing `__version` column once before you upgrade. SQLite needs no change.

```sql
-- PostgreSQL and PGlite
ALTER TABLE "<table>" ALTER COLUMN "__version" TYPE TEXT USING "__version"::text;

-- MySQL
ALTER TABLE `<table>` MODIFY `__version` VARCHAR(255) NULL;
```

The full list of changes and fixes is in the [changelog](https://github.com/Agrejus/routier/blob/main/CHANGELOG.md).

## Next steps

- [Install Routier](/getting-started/installation)
- [Follow the Quick Start](/getting-started/quick-start)
- [Try the Playground](/getting-started/playground)
