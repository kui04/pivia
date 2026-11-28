/** Returns true when the error reports a closed or closing connection. */
export function isInvalidStateError(error: unknown): boolean {
    if (typeof DOMException !== "undefined" && error instanceof DOMException) {
        return error.name === "InvalidStateError";
    }
    return error instanceof Error && error.name === "InvalidStateError";
}

/** Returns true when the error reports an exhausted storage quota. */
export function isQuotaExceededError(error: unknown): boolean {
    if (typeof DOMException !== "undefined" && error instanceof DOMException) {
        return error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED";
    }
    return (
        error instanceof Error && (error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED")
    );
}

/** Converts one IDB request into a promise for its result. */
export function requestResult<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => {
            resolve(request.result);
        };
        request.onerror = () => {
            reject(request.error ?? new Error("IndexedDB request failed."));
        };
    });
}

/**
 * Resolves when the transaction commits, or rejects with the transaction error.
 *
 * `addEventListener` keeps multiple awaits working; assigning `oncomplete` would let a second
 * caller overwrite the first handler.
 */
export function transactionComplete(transaction: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        transaction.addEventListener("complete", () => resolve(), { once: true });
        transaction.addEventListener(
            "error",
            () => reject(transaction.error ?? new Error("IndexedDB transaction failed.")),
            { once: true },
        );
        transaction.addEventListener(
            "abort",
            () => reject(transaction.error ?? new Error("IndexedDB transaction aborted.")),
            { once: true },
        );
    });
}
