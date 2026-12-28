# `@aster-js/db` — Specification Draft

## 1. Purpose & Design Goals

`@aster-js/db` provides a simplified **Entity Framework Core**-inspired persistence and Unit-of-Work layer for browser, PWA, and local-first TypeScript applications, natively unified with **`@aster-js/iterators`** and **`@aster-js/ioc`**.

### Core Principles
1. **Native Merger with `@aster-js/iterators`**: `DbSet<TEntity>` and `DbQuery<TEntity>` subclass `AsyncQueryBase<TEntity>` (`IAsyncQuery<TEntity>`). Every `DbSet` immediately supports all `@aster-js/iterators` async query mixins (`filter`, `map`, `sort`, `thenBy`, `slice`/`take`/`skip`, `chunk`, `lookup`, `scalar` helpers, `.fetch()` -> `ArrayQuery<T>`, `.toArray()`) while streaming lazily over underlying storage cursors.
2. **Simplified EF Core `DbContext` & Unit of Work**: Familiar `DbContext`, `DbSet<TEntity, TKey>`, `ChangeTracker`, and atomic `saveChanges()` committed inside a single storage transaction.
3. **Dual Schema Modeling (Decorators + Fluent Builder)**: Define schemas via decorators (`@Entity`, `@Key`, `@Index` using `@aster-js/core` `Tag`) on classes **or** via fluent `ModelBuilder` on plain TypeScript interfaces/POJOs.
4. **Local-First & P2P Sync Ready**: `saveChanges()` emits structured `EntityChangeRecord` diffs (`onChangesSaved: IEvent`) and exposes `applyExternalChanges(...)` with revision/HLC conflict hooks so state replicates cleanly across `@aster-js/bus` and `@aster-js/rtc`.
5. **Pluggable Storage Drivers**: `IndexedDbStorageDriver` for persistent browser/PWA storage and `MemoryDbStorageDriver` for fast Karma/Mocha tests and ephemeral contexts.

---

## 2. Deep Integration with `@aster-js/iterators`

### Why Subclassing `AsyncQueryBase<T>` Works So Cleanly
In `@aster-js/iterators`, `AsyncQueryBase<T>` requires a single primitive—`[Symbol.asyncIterator](): AsyncIterator<T>`—and decorates the class via `@QueryMixins(...IAsyncIterableMixins)`.

`@aster-js/db` separates query execution into two cooperating tiers:

1. **Storage Pushdown Tier (`DbQueryPlan`)**:
   - Captures index selection (`byIndex(name, DbKeyRange, direction)`), primary-key range (`byKey(DbKeyRange, direction)`), cursor direction (`"asc" | "desc"`), and optional pushdown `limit` before opening the storage cursor.
   - `DbKeyRange` provides transport-neutral range descriptors (`DbKeyRange.only(x)`, `DbKeyRange.between(lo, hi)`, `DbKeyRange.above(x)`, `DbKeyRange.below(x)`, `DbKeyRange.startsWith(prefix)`) compiled to native `IDBKeyRange` in IndexedDB or binary-search bounds in Memory.
2. **Lazy Iterator Tier (`AsyncQueryBase<T>` from `@aster-js/iterators`)**:
   - `[Symbol.asyncIterator]()` streams records from `IDbStorageDriver.scan(plan)` in micro-batches (to avoid IndexedDB transaction auto-commit stalls across `await` boundaries while keeping memory O(batchSize)) and hydrates entities through the `ChangeTracker` (unless `.asNoTracking()` is set).
   - Early termination in `@aster-js/iterators` (e.g., `.filter(...).take(5)` or `.first()`) triggers `iterator.return()` and stops scanning remaining rows immediately.

### Example Query Ergonomics

```ts
// Streams from the "byStatusAndCreatedAt" compound index in descending order,
// filters via @aster-js/iterators, takes top 25, and returns an ArrayQuery<Task>
// ready to render directly in @aster-js/view!
const recentOpenTasks = await db.tasks
    .byIndex("status_createdAt", DbKeyRange.between(["open", 0], ["open", Date.now()]), "desc")
    .asNoTracking()
    .filter(task => !task.isArchived)
    .take(25)
    .fetch(); // Returns @aster-js/iterators ArrayQuery<Task>
```

---

## 3. Entity Modeling & `DbContext` API

### 3.1 Option A: Decorator-Driven Entities (`@aster-js/core` `Tag`)

```ts
import { Entity, Key, Index, ConcurrencyToken } from "@aster-js/db";

@Entity("customers")
@Index(["tenantId", "lastName"], { name: "ix_tenant_lastname" })
export class Customer {
    @Key()
    id!: string;

    @Index({ unique: true })
    email!: string;

    tenantId!: string;
    firstName!: string;
    lastName!: string;

    @ConcurrencyToken()
    hlcVersion!: string;
}
```

### 3.2 Option B: Fluent `ModelBuilder` (Plain TypeScript Interfaces)

```ts
export interface NoteRecord {
    id: string;
    roomId: string;
    title: string;
    updatedAt: number;
}

export class LunaDbContext extends DbContext {
    readonly customers = this.set<Customer, string>(Customer);
    readonly notes = this.set<NoteRecord, string>("notes");

    protected override onModelCreating(model: ModelBuilder): void {
        model.entity<NoteRecord>("notes")
            .hasKey("id")
            .hasIndex("byRoom", ["roomId", "updatedAt"]);
    }
}
```

---

## 4. Change Tracking, Unit of Work & P2P Sync Hooks

### 4.1 Change Tracking Strategy
- **Identity Map**: Within a `DbContext` scope, querying the same primary key twice returns the same tracked instance (`ReferenceEquals`).
- **Snapshot Diffing (Zero Proxy Magic by Default)**:
  - When an entity enters the tracker as `Unchanged` (loaded from storage or after `saveChanges()`), a `structuredClone` baseline snapshot is stored.
  - Calling `db.customers.update(entity)` marks it `Modified`, **or** `changeTracker.detectChanges()` (run automatically inside `saveChanges()`) compares current fields against the snapshot to detect mutated properties automatically—just like EF Core!
  - `.asNoTracking()` skips snapshot allocation and identity-map caching for read-heavy views.

### 4.2 Atomic `saveChanges()`
1. Runs `changeTracker.detectChanges()`.
2. Validates concurrency tokens / revision stamps if configured.
3. Opens a single multi-store read/write transaction on `IDbStorageDriver` covering only affected stores.
4. Applies inserts, updates, and deletes atomically; rolls back tracker state on transaction abort.
5. Promotes tracked states (`Added` / `Modified` -> `Unchanged` with fresh baseline; `Deleted` -> `Detached`) and emits `onChangesSaved: IEvent<[readonly EntityChangeRecord[]]>`.

### 4.3 P2P / External Replication Hook (`applyExternalChanges`)
To integrate cleanly with `@aster-js/bus` and `@aster-js/rtc` without infinite echo loops:

```ts
await db.applyExternalChanges(incomingChanges, {
    conflictResolver: (local, remote) =>
        compareHlc(remote.hlcVersion, local.hlcVersion) >= 0 ? "acceptRemote" : "keepLocal"
});
```
- Commits accepted remote mutations atomically.
- Updates any currently tracked in-memory instances in the `IdentityMap`.
- Emits `onExternalChangesApplied: IEvent<[readonly EntityChangeRecord[]]>` (distinct from local `onChangesSaved`, so your outbound P2P sync subscriber only broadcasts *local* commits while UI views can listen to `onDataChanged` covering both!).

---

## 5. Service Architecture & Configuration (`@aster-js/ioc`)

| Service Identifier | Default Lifetime | Responsibility |
| :--- | :--- | :--- |
| `IDbStorageDriver` | Singleton | Low-level transactional key-value/index engine (`IndexedDbStorageDriver` or `MemoryDbStorageDriver`). |
| `IDbModelRegistry` | Singleton | Compiled immutable schema (`DbStoreSchema`, keys, indexes, version hash/number). |
| `IDbContext` (or Concrete Subclass) | Scoped (per Part/Action) or Singleton | Unit of Work, `DbSet` accessors, `ChangeTracker`, and change events. |

```ts
import { SinglePageApplication } from "@aster-js/app";
import { configureDb, useIndexedDb } from "@aster-js/db";
import { LunaDbContext } from "./data/luna-db-context";

SinglePageApplication.start("Luna", builder => {
    configureDb(builder, LunaDbContext, {
        driver: useIndexedDb({ databaseName: "luna-local-db", version: 1 })
    });
});
```

---

## 6. Planned Source Layout

```text
src/
├── abstraction/
│   ├── db-service-id.ts
│   ├── idb-context.ts
│   ├── idb-set.ts
│   ├── idb-query.ts
│   ├── idb-storage-driver.ts
│   ├── db-key-range.ts
│   └── index.ts
├── metadata/
│   ├── decorators.ts            # @Entity, @Key, @Index, @ConcurrencyToken (via Tag)
│   ├── model-builder.ts         # Fluent schema builder
│   └── db-model.ts              # Compiled store & index descriptors
├── tracking/
│   ├── entity-entry.ts          # Snapshot, state, dirty field diffing
│   ├── identity-map.ts
│   └── change-tracker.ts
├── query/
│   ├── db-query-plan.ts
│   ├── db-query.ts              # Extends AsyncQueryBase<T> from @aster-js/iterators
│   └── db-set.ts                # Extends DbQuery<T> + CRUD staging methods
├── context/
│   └── db-context.ts
├── drivers/
│   ├── memory/
│   │   └── memory-storage-driver.ts
│   └── indexeddb/
│       ├── idb-cursor-batcher.ts# Micro-batched cursor reader safe across async yields
│       └── indexeddb-storage-driver.ts
├── configuration/
│   └── configure-db.ts
└── index.ts
```

---

## 7. Open Questions for Review

1. **Navigation Properties / Relations (`.include(...)`)**: For v1, would you like explicit foreign-key loading helper (`.include("orders", ...)` batched via `byIndex` lookup after fetching parent batch), or keep v1 strictly aggregate/document-per-store without relational joins?
2. **`DbContext` Default Lifetime in SPA**: In a serverless SPA/PWA, do you prefer `DbContext` registered as **transient/scoped per unit of work** (via `IDbContextFactory.createContext()`) so concurrent async operations never collide on a single `saveChanges()`, or a **singleton live context**? (Supporting both `IDbContextFactory<T>` + scoped `T` mirrors EF Core cleanly.)
3. **Built-in Soft Tombstones for P2P Deletes**: Should `@Entity({ tombstones: true })` automatically retain lightweight deletion tombstones (`{ key, deletedAtHlc }`) in a shadow store so offline P2P peers learn about deletions when they reconnect later?
