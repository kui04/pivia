import {
    IDBCursor,
    IDBCursorWithValue,
    IDBDatabase,
    IDBFactory,
    IDBIndex,
    IDBKeyRange,
    IDBObjectStore,
    IDBOpenDBRequest,
    IDBRequest,
    IDBTransaction,
    IDBVersionChangeEvent,
} from "fake-indexeddb";
import { afterEach, beforeEach, vi } from "vitest";

/**
 * `idb` reads the browser IndexedDB constructors from the global scope, so the unit tests install
 * `fake-indexeddb` there instead of injecting a factory through the cache constructors.
 */
const IDB_GLOBALS = {
    IDBCursor,
    IDBCursorWithValue,
    IDBDatabase,
    IDBIndex,
    IDBKeyRange,
    IDBObjectStore,
    IDBOpenDBRequest,
    IDBRequest,
    IDBTransaction,
    IDBVersionChangeEvent,
} as const;

/** Installs a fresh fake IndexedDB for each test in the calling file. */
export function installFakeIndexedDb(): void {
    beforeEach(() => {
        for (const [name, value] of Object.entries(IDB_GLOBALS)) {
            vi.stubGlobal(name, value);
        }
        vi.stubGlobal("indexedDB", new IDBFactory());
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });
}
