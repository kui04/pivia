import { useEffect, useRef, useState } from "react";

/**
 * Controls when a rapid sequence of updates to a frame-coalesced value must commit synchronously.
 */
export interface FrameCoalesceOptions<T> {
    /** Return true when `prev -> next` should bypass animation-frame batching and commit immediately. */
    readonly flushImmediately?: ((prev: T, next: T) => boolean) | undefined;
}

/** Headless frame coalescer used by {@link useFrameCoalescedValue} to limit burst commits to once per frame. */
export interface FrameCoalescer<T> {
    dispose(): void;
    push(next: T, flushImmediately?: (prev: T, next: T) => boolean): void;
}

/** Frame scheduler abstraction used by {@link createFrameCoalescer} so burst batching can be unit tested. */
export interface FrameScheduler {
    readonly cancel: (handle: number) => void;
    readonly request: (callback: () => void) => number;
}

const DEFAULT_FRAME_SCHEDULER: FrameScheduler | undefined =
    typeof requestAnimationFrame === "function" && typeof cancelAnimationFrame === "function"
        ? {
              cancel: (handle) => {
                  cancelAnimationFrame(handle);
              },
              request: (callback) => requestAnimationFrame(callback),
          }
        : undefined;

/**
 * Creates a cancellable per-frame value coalescer that commits structural transitions at once
 * and collapses bursts between animation frames to the latest pushed value.
 */
export function createFrameCoalescer<T>(
    initial: T,
    commit: (next: T) => void,
    scheduler: FrameScheduler | undefined = DEFAULT_FRAME_SCHEDULER,
): FrameCoalescer<T> {
    let committed = initial;
    let latest = initial;
    let frameHandle: null | number = null;

    const cancelScheduled = (): void => {
        if (frameHandle !== null && scheduler !== undefined) {
            scheduler.cancel(frameHandle);
            frameHandle = null;
        }
    };

    return {
        dispose() {
            cancelScheduled();
        },
        push(next, flushImmediately) {
            latest = next;
            if (Object.is(next, committed)) {
                cancelScheduled();
                return;
            }
            if (scheduler === undefined || flushImmediately?.(committed, next) === true) {
                cancelScheduled();
                committed = next;
                commit(next);
                return;
            }
            if (frameHandle !== null) {
                return;
            }
            frameHandle = scheduler.request(() => {
                frameHandle = null;
                if (!Object.is(latest, committed)) {
                    committed = latest;
                    commit(latest);
                }
            });
        },
    };
}

/**
 * Coalesces rapid value updates (such as streamed tokens) to at most one React commit per animation
 * frame, while flushing structural transitions immediately.
 */
export function useFrameCoalescedValue<T>(value: T, options?: FrameCoalesceOptions<T>): T {
    const [committed, setCommitted] = useState(value);
    const flushImmediately = options?.flushImmediately;
    const coalescerRef = useRef<FrameCoalescer<T> | null>(null);

    useEffect(() => {
        coalescerRef.current ??= createFrameCoalescer(value, (next) => {
            setCommitted(() => next);
        });
        coalescerRef.current.push(value, flushImmediately);
    }, [value, flushImmediately]);

    useEffect(
        () => () => {
            coalescerRef.current?.dispose();
            coalescerRef.current = null;
        },
        [],
    );

    return committed;
}
