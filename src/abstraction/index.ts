import { IDisposable } from "@aster-js/core";
import { IEvent } from "@aster-js/events";
import { IAsyncQuery } from "@aster-js/iterators";
import { DbServiceId } from "./db-service-id";

export * from "./db-service-id";

export type DbValidKey = string | number | Date | readonly DbValidKey[];

export enum EntityState {
    detached = "detached",
    unchanged = "unchanged",
    added = "added",
    modified = "modified",
    deleted = "deleted"
}

export interface EntityChangeRecord<TEntity = unknown, TKey = DbValidKey> {
    readonly storeName: string;
    readonly key: TKey;
    readonly state: EntityState.added | EntityState.modified | EntityState.deleted;
    readonly current?: TEntity;
    readonly original?: TEntity;
    readonly timestamp: number;
}

export interface IDbQuery<TEntity> extends IAsyncQuery<TEntity> {
    asNoTracking(): IDbQuery<TEntity>;
}

export interface IDbSet<TEntity, TKey = DbValidKey> extends IDbQuery<TEntity> {
    readonly storeName: string;
    find(key: TKey): Promise<TEntity | undefined>;
    byIndex(indexName: string, keyOrRange?: unknown, direction?: "asc" | "desc"): IDbQuery<TEntity>;
    add(entity: TEntity): TEntity;
    addRange(entities: Iterable<TEntity>): void;
    update(entity: TEntity): TEntity;
    remove(entityOrKey: TEntity | TKey): void;
}

export const IDbStorageDriver = DbServiceId<IDbStorageDriver>("IDbStorageDriver");

export interface IDbStorageDriver extends IDisposable {
    readonly name: string;
    open(): Promise<void>;
    close(): Promise<void>;
}

export const IDbContext = DbServiceId<IDbContext>("IDbContext");

export interface IDbContext extends IDisposable {
    readonly onChangesSaved: IEvent<[changes: readonly EntityChangeRecord[]]>;
    saveChanges(): Promise<readonly EntityChangeRecord[]>;
}
