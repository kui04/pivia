import type { DatabaseSchema, DatabaseUnavailableReason, IndexedDbOptions, StoreMap, TransactionMode } from "./types";

import { requestResult, transactionComplete } from "./requests";

/** Result of opening one database. */
export type DatabaseOpenResult<Stores extends StoreMap> =
    | { readonly database: IndexedDb<Stores>; readonly kind: "open" }
    | { readonly kind: "unavailable"; readonly reason: DatabaseUnavailableReason };

/** One open database connection. */
export interface IndexedDb<Stores extends StoreMap> {
    /** Clears every store in the schema. */
    clearAll(): Promise<void>;
    /** Closes the connection; later runs reject. */
    close(): void;
    /** True after `close()` or after the browser closed the connection. */
    readonly closed: boolean;
    readonly keyRange: typeof IDBKeyRange;
    /**
     * Runs one transaction over `storeNames` and resolves after it commits.
     *
     * The callback only sees the named stores, so a store outside the transaction is a compile
     * error. Do not await non-IndexedDB work inside the callback: the browser commits the
     * transaction as soon as its request queue empties. A callback error aborts the transaction,
     * so no partial write survives.
     */
    run<Names extends readonly (keyof Stores & string)[], Result>(
        storeNames: Names,
        mode: TransactionMode,
        run: (tx: TypedTransaction<Pick<Stores, Names[number]>>) => Promise<Result>,
    ): Promise<Result>;
    readonly schema: DatabaseSchema<Stores>;
}

/** One typed object store used inside a transaction. */
export interface TypedObjectStore<Row, Key extends IDBValidKey> {
    clear(): Promise<void>;
    count(query?: IDBKeyRange | Key): Promise<number>;
    delete(key: IDBKeyRange | Key): Promise<void>;
    get(key: Key): Promise<Row | undefined>;
    getAll(query?: IDBKeyRange | Key): Promise<Row[]>;
    /** Inserts or replaces the row; the store key path supplies the key. */
    put(row: Row): Promise<void>;
}

/** One transaction over the stores named when it opened. */
export interface TypedTransaction<Stores extends StoreMap> {
    store<Name extends keyof Stores & string>(name: Name): TypedObjectStore<Stores[Name]["row"], Stores[Name]["key"]>;
}

/**
 * Opens one IndexedDB database and applies the schema on upgrade.
 *
 * Missing stores are created on `upgradeneeded`, so raising `version` adds a store. Destructive
 * migrations are outside this contract for now.
 */
export function openIndexedDb<Stores extends StoreMap>(
    schema: DatabaseSchema<Stores>,
    options: IndexedDbOptions = {},
): Promise<DatabaseOpenResult<Stores>> {
    const factory = "indexedDB" in options ? options.indexedDB : globalThis.indexedDB;
    const keyRange = "keyRange" in options ? options.keyRange : globalThis.IDBKeyRange;
    if (factory === undefined || keyRange === undefined) {
        return Promise.resolve({ kind: "unavailable", reason: "unsupported" });
    }

    return new Promise((resolve) => {
        let settled = false;
        let request: IDBOpenDBRequest;
        try {
            request = factory.open(schema.name, schema.version);
        } catch (error) {
            resolve({ kind: "unavailable", reason: unavailableReason(error) });
            return;
        }

        request.onupgradeneeded = () => {
            const db = request.result;
            for (const [name, definition] of Object.entries(schema.stores)) {
                if (!db.objectStoreNames.contains(name)) {
                    const keyPath =
                        typeof definition.keyPath === "string" ? definition.keyPath : [...definition.keyPath];
                    db.createObjectStore(name, { keyPath });
                }
            }
        };

        request.onsuccess = () => {
            const db = request.result;
            if (settled) {
                db.close();
                return;
            }
            settled = true;
            resolve({ database: createHandle(schema, db, keyRange), kind: "open" });
        };

        request.onerror = () => {
            if (settled) {
                return;
            }
            settled = true;
            resolve({ kind: "unavailable", reason: unavailableReason(request.error) });
        };

        request.onblocked = () => {
            if (settled) {
                return;
            }
            settled = true;
            resolve({ kind: "unavailable", reason: "blocked" });
        };
    });
}

function createHandle<Stores extends StoreMap>(
    schema: DatabaseSchema<Stores>,
    db: IDBDatabase,
    keyRange: typeof IDBKeyRange,
): IndexedDb<Stores> {
    let closed = false;
    db.onversionchange = () => {
        db.close();
        closed = true;
    };
    db.onclose = () => {
        closed = true;
    };

    const assertOpen = (): void => {
        if (closed) {
            throw new DOMException("The database connection is closed.", "InvalidStateError");
        }
    };

    const run = async <Names extends readonly (keyof Stores & string)[], Result>(
        storeNames: Names,
        mode: TransactionMode,
        callback: (tx: TypedTransaction<Pick<Stores, Names[number]>>) => Promise<Result>,
    ): Promise<Result> => {
        assertOpen();
        const transaction = db.transaction([...storeNames], mode);
        const done = transactionComplete(transaction);
        const typed = createTransaction<Pick<Stores, Names[number]>>(transaction);
        try {
            const result = await callback(typed);
            await done;
            return result;
        } catch (error) {
            try {
                transaction.abort();
            } catch {
                // The transaction can already be inactive after its own error.
            }
            // Keep the abort rejection from masking the callback error.
            void done.catch(() => undefined);
            throw error;
        }
    };

    const clearAll = async (): Promise<void> => {
        assertOpen();
        const names = Object.keys(schema.stores);
        if (names.length === 0) {
            return;
        }
        const transaction = db.transaction(names, "readwrite");
        const done = transactionComplete(transaction);
        for (const name of names) {
            transaction.objectStore(name).clear();
        }
        await done;
    };

    return {
        clearAll,
        close: () => {
            if (closed) {
                return;
            }
            closed = true;
            db.close();
        },
        get closed() {
            return closed;
        },
        keyRange,
        run,
        schema,
    };
}

function createTransaction<Stores extends StoreMap>(transaction: IDBTransaction): TypedTransaction<Stores> {
    return {
        store: <Name extends keyof Stores & string>(name: Name) =>
            createTypedStore<Stores[Name]["row"], Stores[Name]["key"]>(transaction.objectStore(name)),
    };
}

// IDB requests are typed `any`; the schema's row type is the proof the caller carries.
function createTypedStore<Row, Key extends IDBValidKey>(store: IDBObjectStore): TypedObjectStore<Row, Key> {
    return {
        clear: async () => {
            await requestResult(store.clear());
        },
        count: (query) => requestResult<number>(query === undefined ? store.count() : store.count(query)),
        delete: async (key) => {
            await requestResult(store.delete(key));
        },
        get: (key) => requestResult(store.get(key) as IDBRequest<Row | undefined>),
        getAll: (query) =>
            requestResult((query === undefined ? store.getAll() : store.getAll(query)) as IDBRequest<Row[]>),
        put: async (row) => {
            await requestResult(store.put(row));
        },
    };
}

function unavailableReason(error: unknown): DatabaseUnavailableReason {
    const name = typeof error === "object" && error !== null && "name" in error ? String(error.name) : "";
    return name === "SecurityError" || name === "NotAllowedError" ? "denied" : "error";
}
