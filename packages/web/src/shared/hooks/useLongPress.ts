import { type PointerEvent, useCallback, useEffect, useRef } from "react";

const DEFAULT_DELAY_MS = 500;
const DEFAULT_MOVE_TOLERANCE_PX = 10;

/** Options for {@link useLongPress}. */
export interface UseLongPressOptions {
    readonly delayMs?: number | undefined;
    readonly disabled?: boolean | undefined;
    readonly moveTolerancePx?: number | undefined;
    readonly onLongPress: () => void;
}

/** Pointer event handlers and helper returned by {@link useLongPress}. */
export interface UseLongPressResult<TElement extends HTMLElement> {
    readonly cancel: () => void;
    /** Returns `true` once if the preceding touch triggered a long press, resetting the flag. */
    readonly consumeLongPress: () => boolean;
    readonly handlers: {
        readonly onPointerCancel: () => void;
        readonly onPointerDown: (event: PointerEvent<TElement>) => void;
        readonly onPointerLeave: () => void;
        readonly onPointerMove: (event: PointerEvent<TElement>) => void;
        readonly onPointerUp: () => void;
    };
}

/**
 * Detect a stationary touch long-press while cancelling immediately on scroll drift.
 *
 * Non-touch pointers are ignored so mouse interactions stay unaffected.
 */
export function useLongPress<TElement extends HTMLElement = HTMLElement>({
    delayMs = DEFAULT_DELAY_MS,
    disabled = false,
    moveTolerancePx = DEFAULT_MOVE_TOLERANCE_PX,
    onLongPress,
}: UseLongPressOptions): UseLongPressResult<TElement> {
    const timerRef = useRef<number | undefined>(undefined);
    const originRef = useRef<{ readonly x: number; readonly y: number } | undefined>(undefined);
    const triggeredRef = useRef(false);
    const callbackRef = useRef(onLongPress);

    useEffect(() => {
        callbackRef.current = onLongPress;
    }, [onLongPress]);

    const cancel = useCallback(() => {
        window.clearTimeout(timerRef.current);
        timerRef.current = undefined;
        originRef.current = undefined;
    }, []);

    useEffect(() => cancel, [cancel]);

    const onPointerDown = useCallback(
        (event: PointerEvent<TElement>) => {
            triggeredRef.current = false;
            if (disabled || event.pointerType !== "touch") {
                return;
            }
            cancel();
            originRef.current = { x: event.clientX, y: event.clientY };
            timerRef.current = window.setTimeout(() => {
                triggeredRef.current = true;
                callbackRef.current();
            }, delayMs);
        },
        [cancel, delayMs, disabled],
    );

    const onPointerMove = useCallback(
        (event: PointerEvent<TElement>) => {
            const origin = originRef.current;
            if (origin === undefined) {
                return;
            }
            if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > moveTolerancePx) {
                cancel();
            }
        },
        [cancel, moveTolerancePx],
    );

    const consumeLongPress = useCallback(() => {
        if (!triggeredRef.current) {
            return false;
        }
        triggeredRef.current = false;
        return true;
    }, []);

    return {
        cancel,
        consumeLongPress,
        handlers: {
            onPointerCancel: cancel,
            onPointerDown,
            onPointerLeave: cancel,
            onPointerMove,
            onPointerUp: cancel,
        },
    };
}
