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
