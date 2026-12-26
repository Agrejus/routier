# Routier Monorepo

> **Routier 1.0 is out.** The APIs are stable and follow semantic versioning. [See what's new in 1.0](https://routier.dev/getting-started/routier-1-0).

Routier is a TypeScript data layer with one API over many databases. Define schemas, create collections and run live queries. Storage plugins connect them to IndexedDB, SQLite, PostgreSQL, MongoDB and more.

**[📖 Documentation](https://routier.dev/)** · **[Playground](https://routier.dev/playground/)** · **[Quick Start](https://routier.dev/getting-started/quick-start)**

## Features

- **Schemas**: typed entities with keys, indexes, defaults, computed properties and transforms
- **Live queries**: subscriptions that run again when the data changes
- **Rich queries**: [joins](https://routier.dev/concepts/queries/joins), aggregation, [full-text search](https://routier.dev/concepts/queries/full-text-search) and [vector search](https://routier.dev/concepts/queries/vector-search)
- **Optimistic updates**: reads show a write from a fast local store while the source store saves it
- **Change tracking**: Routier records entity changes until you save them
- **Local-first sync**: HTTP replication, stale-while-revalidate reads and CouchDB sync
- **Swappable storage**: change the plugin and keep your schemas and queries
- **Framework bindings**: React, Vue, Svelte, Solid, Angular, Lit and TanStack Query

## Quick Start

```bash
npm install @routier/core @routier/datastore @routier/memory-plugin
```

```ts
import { DataStore } from "@routier/datastore";
import { MemoryPlugin } from "@routier/memory-plugin";
import { s } from "@routier/core/schema";

const userSchema = s
  .define("users", {
    id: s.string().key().identity(),
    name: s.string(),
    email: s.string().distinct(),
  })
  .compile();

class AppContext extends DataStore {
  constructor() {
    super(new MemoryPlugin("routier-app"));
  }
  users = this.collection(userSchema).proxy().create();
}

const ctx = new AppContext();

await ctx.users.addAsync({ name: "Ada", email: "ada@example.com" });
await ctx.saveChangesAsync();

ctx.users
  .subscribe()
  .where((u) => u.name.startsWith("A"))
  .toArray((result) => {
    console.log("Live query result:", result);
  });
```

## Packages

### Core

| Package | What it does |
| --- | --- |
| [`@routier/core`](https://www.npmjs.com/package/@routier/core) | Schemas, expressions, the plugin interface and wrapper plugins |
| [`@routier/datastore`](https://www.npmjs.com/package/@routier/datastore) | `DataStore` with collections, queries, change tracking and views |
| [`@routier/cli`](https://routier.dev/concepts/schema/generating-schemas) | Generates schema functions ahead of time, for apps that run without `unsafe-eval` |
| [`@routier/devtools`](https://routier.dev/integrations/devtools/) | A drawer in your page that shows your store's data and every query it runs |

### Storage Plugins

| Package | Where the data lives |
| --- | --- |
| [`@routier/memory-plugin`](https://routier.dev/integrations/plugins/built-in-plugins/memory/README) | Memory, with no persistence |
| [`@routier/browser-storage-plugin`](https://routier.dev/integrations/plugins/built-in-plugins/local-storage/README) | Browser `localStorage` or `sessionStorage` |
| [`@routier/dexie-plugin`](https://routier.dev/integrations/plugins/built-in-plugins/dexie/README) | Browser IndexedDB, through Dexie |
| [`@routier/pouchdb-plugin`](https://routier.dev/integrations/plugins/built-in-plugins/pouchdb/README) | PouchDB, with CouchDB sync |
| [`@routier/sqlite-plugin`](https://routier.dev/integrations/plugins/built-in-plugins/sqlite/README) | SQLite in Node or the browser, Turso and Cloudflare D1 |
| [`@routier/pglite-plugin`](https://routier.dev/integrations/plugins/built-in-plugins/pglite/README) | PostgreSQL in WebAssembly, in the browser or Node |
| [`@routier/postgresql-plugin`](https://routier.dev/integrations/plugins/built-in-plugins/server-databases) | PostgreSQL |
| [`@routier/mysql-plugin`](https://routier.dev/integrations/plugins/built-in-plugins/server-databases) | MySQL |
| [`@routier/mongodb-plugin`](https://routier.dev/integrations/plugins/built-in-plugins/server-databases) | MongoDB |
| [`@routier/file-system-plugin`](https://routier.dev/integrations/plugins/built-in-plugins/file-system/README) | JSON files in Node |

### Framework Bindings

| Package | What it adds |
| --- | --- |
| [`@routier/react`](https://routier.dev/integrations/react/) | React hooks, also for [Preact](https://routier.dev/integrations/preact/) and [React Native](https://routier.dev/integrations/react-native/) |
| [`@routier/vue`](https://routier.dev/integrations/vue/) | Vue composables |
| [`@routier/svelte`](https://routier.dev/integrations/svelte/) | Svelte stores |
| [`@routier/solid`](https://routier.dev/integrations/solid/) | Solid signals |
| [`@routier/angular`](https://routier.dev/integrations/angular/) | Angular signals and Observables |
| [`@routier/lit`](https://routier.dev/integrations/lit/) | A Lit reactive controller |
| [`@routier/tanstack-query`](https://routier.dev/integrations/tanstack-query/) | Live queries as TanStack Query options |

### Sync, Files, Encryption and Tracing

| Package | What it adds |
| --- | --- |
| [`@routier/replication-plugin`](https://routier.dev/integrations/plugins/built-in-plugins/replication/README) | HTTP transport, local mirrors, stale-while-revalidate reads and optimistic updates |
| [`@routier/blob-plugin`](https://routier.dev/integrations/plugins/built-in-plugins/files) | File storage: metadata in your database, bytes in memory, the file system or S3 |
| [`@routier/encryption`](https://routier.dev/integrations/plugins/built-in-plugins/encryption) | AES-GCM encryption for schema properties |
| [`@routier/otel-plugin`](https://routier.dev/integrations/plugins/built-in-plugins/otel) | One OpenTelemetry span for each database operation |

`@routier/core/plugins` also has [wrapper plugins](https://routier.dev/integrations/plugins/built-in-plugins/wrappers) for caching, retries, concurrency, batching and telemetry.

### For Plugin Authors

A storage plugin implements `query()`, `bulkPersist()` and `destroy()`. [Build a storage plugin](https://routier.dev/integrations/plugins/create-your-own/) shows how.

| Package | What it has |
| --- | --- |
| [`@routier/sql-plugin-core`](https://www.npmjs.com/package/@routier/sql-plugin-core) | Shared SQL dialect and result translation code |
| [`@routier/postgres-plugin-core`](https://www.npmjs.com/package/@routier/postgres-plugin-core) | PostgreSQL code that works with any client |

## Repository Structure

This monorepo uses npm workspaces.

| Folder | Contents |
| --- | --- |
| `core/`, `datastore/`, `cli/` | The core packages |
| `plugins/` | Storage plugins, framework bindings, devtools and the other add-ons |
| `docs/` | The [routier.dev](https://routier.dev/) site, built with VitePress |
| `examples/` | Example apps, including the Playground and the Lab |
| `specs/` | Design notes and plans |
| `tooling/` | Tests, benchmarks, architecture checks, mutation configs and release scripts |

## Development

Use a current Node.js LTS release and npm.

```bash
npm install
npm run build
npm test
```

| Script | What it does |
| --- | --- |
| `npm run build` | Builds all packages |
| `npm test` | Runs the Jest suites |
| `npm run lint` | Lints the packages |
| `npm run typecheck` | Type-checks the packages, doc snippets and examples |
| `npm run test:e2e` | Runs the end-to-end suite |
| `npm run benchmark` | Runs the performance benchmarks |
| `npm run typedoc` | Regenerates the API reference |
| `npm run docs:prepare` | Extracts and syncs the documentation code samples |
| `npm run bump` | Bumps the version of a package |

To run one package's tests, name its Jest project:

```bash
npx jest --selectProjects datastore
```

## Documentation

- **[Getting Started](https://routier.dev/getting-started/overview)**: installation and setup
- **[Why Routier](https://routier.dev/getting-started/why-routier)**: what Routier solves
- **[Concepts](https://routier.dev/concepts/)**: schemas, queries and architecture
- **[Guides](https://routier.dev/guides/)**: live queries, syncing, migrations and history tracking
- **[CRUD](https://routier.dev/how-to/crud/README)**: create, read, update and delete
- **[Integrations](https://routier.dev/integrations/)**: plugins and frameworks
- **[API reference](https://routier.dev/api/)**: every public API

## Contributing

See [CONTRIBUTING.md](docs/CONTRIBUTING.md) for guidelines on contributing to Routier.

## License

See [LICENSE.txt](LICENSE.txt) for license information.
