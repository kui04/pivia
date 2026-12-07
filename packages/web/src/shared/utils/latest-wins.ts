/**
 * Latest-wins async operation guard backed by a monotonic generation counter and `AbortController`.
 *
 * Starting a new operation or cancelling aborts the previous signal and invalidates older `opId`s,
 * so superseded async responses never commit stale state.
 */
export interface LatestWins {
    begin(): OperationHandle;
    cancel(): void;
    finish(opId: number): void;
    isCurrent(opId: number): boolean;
}

/** Handle returned by {@link LatestWins.begin} for one in-flight operation. */
interface OperationHandle {
    readonly opId: number;
    readonly signal: AbortSignal;
}

/** Create a {@link LatestWins} guard kept in closure scope outside reactive store state. */
export function createLatestWins(): LatestWins {
    let activeAbort: AbortController | null = null;
    let generation = 0;

    return {
        begin() {
            generation += 1;
            activeAbort?.abort();
            const controller = new AbortController();
            activeAbort = controller;
            return { opId: generation, signal: controller.signal };
        },
        cancel() {
            generation += 1;
            activeAbort?.abort();
            activeAbort = null;
        },
        finish(opId) {
            if (opId === generation) {
                activeAbort = null;
            }
        },
        isCurrent(opId) {
            return opId === generation;
        },
    };
}
