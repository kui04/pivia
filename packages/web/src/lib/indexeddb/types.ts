/** Declarative database schema. */
export interface DatabaseSchema<Stores extends StoreMap> {
    readonly name: string;
    readonly stores: { readonly [Name in keyof Stores & string]: ObjectStoreDefinition };
    readonly version: number;
}

/** Why a database could not be opened. */
export type DatabaseUnavailableReason = "blocked" | "denied" | "error" | "unsupported";

/** Injected dependencies for `openIndexedDb`. */
export interface IndexedDbOptions {
    /** Defaults to `globalThis.indexedDB`; pass `fake-indexeddb` in Node unit tests. */
    readonly indexedDB?: IDBFactory | undefined;
    /** Defaults to `globalThis.IDBKeyRange`; pass `IDBKeyRange` from `fake-indexeddb` in Node unit tests. */
    readonly keyRange?: typeof IDBKeyRange | undefined;
}

/** Declarative object store definition; the schema map key is the store name. */
export interface ObjectStoreDefinition {
    readonly keyPath: readonly string[] | string;
}

/** Object store name to record type map. */
export type StoreMap = Readonly<Record<string, StoreRecord<unknown, IDBValidKey>>>;

/** One value kind stored in an object store. */
export interface StoreRecord<Row, Key extends IDBValidKey> {
    readonly key: Key;
    readonly row: Row;
}

/** Transaction modes the wrapper may open; `versionchange` stays inside the schema upgrade. */
export type TransactionMode = "readonly" | "readwrite";
