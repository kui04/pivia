import type { SessionManager } from "@earendil-works/pi-coding-agent";

/**
 * Every `SessionManager` method that appends an entry.
 *
 * The SDK emits `entry_appended` for some appends only: `setModel` and `setLabel` write entries
 * without an event, so a transcript built from events alone would miss them.
 */
export const SESSION_APPEND_METHODS = [
    "appendMessage",
    "appendThinkingLevelChange",
    "appendModelChange",
    "appendUsage",
    "appendCompaction",
    "appendCustomEntry",
    "appendSessionInfo",
    "appendCustomMessageEntry",
    "appendContextEdit",
    "appendLabelChange",
    "branchWithSummary",
] as const satisfies readonly (keyof SessionManager)[];

/** One `SessionManager` method that appends an entry. */
type SessionAppendMethod = (typeof SESSION_APPEND_METHODS)[number];

/**
 * Call `onAppend` after any entry-adding `SessionManager` method.
 *
 * Only this instance is wrapped, and the returned function restores every method. A method the SDK
 * dropped is skipped, so an upgrade cannot make session opening fail.
 *
 * The callback is a wake-up signal, not a delta: the caller reads the entry count and diff itself,
 * so a duplicate call is harmless and a missed method is caught by the next one.
 */
export function observeSessionAppends(manager: SessionManager, onAppend: () => void): () => void {
    const target = manager as unknown as Record<SessionAppendMethod, (...args: unknown[]) => unknown>;
    const originals = new Map<SessionAppendMethod, (...args: unknown[]) => unknown>();

    for (const methodName of SESSION_APPEND_METHODS) {
        const original = target[methodName];
        if (typeof original !== "function") {
            continue;
        }
        originals.set(methodName, original);
        target[methodName] = function (this: SessionManager, ...args: unknown[]): unknown {
            // The SDK keeps private state behind `this`, so the method must run with its own receiver.
            const result = original.apply(this, args);
            onAppend();
            return result;
        };
    }

    return () => {
        for (const methodName of originals.keys()) {
            // The methods live on the prototype, so deleting the wrapper restores the original lookup
            // instead of leaving an own copy behind.
            delete target[methodName];
        }
        originals.clear();
    };
}
