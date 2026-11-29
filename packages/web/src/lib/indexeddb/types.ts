import type { DBSchema, IDBPDatabase } from "idb";

/**
 * One IndexedDB database.
 *
 * `upgrade` runs inside the versionchange transaction. Guard each store with
 * `objectStoreNames.contains` so a later version can add stores without recreating the old ones.
 */
export interface DatabaseDefinition<DBTypes extends DBSchema> {
    readonly name: string;
    readonly upgrade: (database: IDBPDatabase<DBTypes>, oldVersion: number) => void;
    readonly version: number;
}

/** Why a database could not be opened. */
export type DatabaseUnavailableReason = "blocked" | "denied" | "error" | "unsupported";
