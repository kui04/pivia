import type { DBSchema, IDBPDatabase, IDBPTransaction, StoreNames } from "idb";

import { openDB } from "idb";

import type { DatabaseDefinition, DatabaseUnavailableReason } from "./types";

/** Result of opening one database. */
export type DatabaseOpenResult<DBTypes extends DBSchema> =
    | { readonly database: IDBPDatabase<DBTypes>; readonly kind: "open" }
    | { readonly kind: "unavailable"; readonly reason: DatabaseUnavailableReason };

const closedDatabases = new WeakSet<object>();

/** Clears every store in one transaction. */
export async function clearDatabase<DBTypes extends DBSchema>(database: IDBPDatabase<DBTypes>): Promise<void> {
    const names = [...database.objectStoreNames];
    if (names.length === 0) {
        return;
    }
    const transaction = database.transaction(names, "readwrite");
    await Promise.all(names.map((name) => transaction.objectStore(name).clear()));
    await transaction.done;
}

/** Closes the connection and records it, so `LazyDatabase.open` opens a new one instead of reusing it. */
export function closeDatabase<DBTypes extends DBSchema>(database: IDBPDatabase<DBTypes>): void {
    closedDatabases.add(database);
    database.close();
}

/**
 * Returns true after `closeDatabase` or after the browser terminated the connection.
 *
 * A direct `IDBPDatabase.close()` is not tracked; call `closeDatabase` instead.
 */
export function isDatabaseClosed<DBTypes extends DBSchema>(database: IDBPDatabase<DBTypes>): boolean {
    return closedDatabases.has(database);
}

/**
 * Opens one IndexedDB database and applies `definition.upgrade` on a version change.
 *
 * `idb` reads the browser `indexedDB` global; unit tests install a fresh `fake-indexeddb` factory
 * with `vi.stubGlobal`. Missing global storage is reported as `unsupported`, and a blocked or
 * denied open is reported as an unavailable result instead of a rejection.
 */
export function openIndexedDb<DBTypes extends DBSchema>(
    definition: DatabaseDefinition<DBTypes>,
): Promise<DatabaseOpenResult<DBTypes>> {
    const globals = globalThis as {
        readonly IDBKeyRange?: typeof IDBKeyRange;
        readonly indexedDB?: IDBFactory;
    };
    if (globals.indexedDB === undefined || globals.IDBKeyRange === undefined) {
        return Promise.resolve({ kind: "unavailable", reason: "unsupported" });
    }

    return new Promise((resolve) => {
        let settled = false;
        let database: IDBPDatabase<DBTypes> | null = null;
        const settle = (result: DatabaseOpenResult<DBTypes>): void => {
            if (settled) {
                return;
            }
            settled = true;
            resolve(result);
        };

        try {
            void openDB<DBTypes>(definition.name, definition.version, {
                blocked: () => {
                    settle({ kind: "unavailable", reason: "blocked" });
                },
                blocking: () => {
                    if (database !== null) {
                        closeDatabase(database);
                    }
                },
                terminated: () => {
                    if (database !== null) {
                        closedDatabases.add(database);
                    }
                },
                upgrade: definition.upgrade,
            }).then(
                (opened) => {
                    if (settled) {
                        // The blocked event already reported the failure; close the late connection.
                        opened.close();
                        return;
                    }
                    database = opened;
                    settle({ database: opened, kind: "open" });
                },
                (error: unknown) => {
                    settle({ kind: "unavailable", reason: unavailableReason(error) });
                },
            );
        } catch (error) {
            settle({ kind: "unavailable", reason: unavailableReason(error) });
        }
    });
}

/**
 * Runs one transaction over `storeNames` and resolves after it commits.
 *
 * Do not await non-IndexedDB work inside `callback`: the browser commits the transaction as soon
 * as its request queue empties. A callback error aborts the transaction, so no partial write
 * survives.
 */
export async function runTransaction<
    DBTypes extends DBSchema,
    Names extends readonly StoreNames<DBTypes>[],
    Mode extends "readonly" | "readwrite",
    Result,
>(
    database: IDBPDatabase<DBTypes>,
    storeNames: Names,
    mode: Mode,
    callback: (transaction: IDBPTransaction<DBTypes, Names, Mode>) => Promise<Result>,
): Promise<Result> {
    const transaction = database.transaction(storeNames, mode);
    try {
        const result = await callback(transaction);
        await transaction.done;
        return result;
    } catch (error) {
        try {
            transaction.abort();
        } catch {
            // The transaction can already be inactive after its own error.
        }
        // Keep the abort rejection from masking the callback error.
        void transaction.done.catch(() => undefined);
        throw error;
    }
}

function unavailableReason(error: unknown): DatabaseUnavailableReason {
    const name = typeof error === "object" && error !== null && "name" in error ? String(error.name) : "";
    return name === "SecurityError" || name === "NotAllowedError" ? "denied" : "error";
}
