import type { WsErrorCode, WsRequestId } from "@pivia/protocol";

import { Type } from "typebox";
import { Value } from "typebox/value";

/** Anything that reports itself as an abort, including the `DOMException` that `fetch` rejects with. */
const AbortErrorSchema = Type.Object({ name: Type.Literal("AbortError") });

/** Failure codes produced by a WebSocket RPC call. */
export type WsRequestErrorCode = "disconnected" | "timeout" | WsErrorCode;

/** HTTP failure raised by the Pivia API client. */
export class ApiError extends Error {
    readonly retryAfterSeconds?: number | undefined;
    readonly status: number;

    /** True when the server rate-limited the request (`429`). */
    get isRateLimited(): boolean {
        return this.status === 429;
    }

    /** True when the server rejected or expired authentication (`401`). */
    get isUnauthorized(): boolean {
        return this.status === 401;
    }

    constructor(status: number, message: string, retryAfterSeconds?: number) {
        super(message);
        this.name = "ApiError";
        this.status = status;
        if (retryAfterSeconds !== undefined) {
            this.retryAfterSeconds = retryAfterSeconds;
        }
    }
}

/** Failure raised when a correlated `/ws` request is rejected, times out, or disconnects. */
export class WsRequestError extends Error {
    readonly code: WsRequestErrorCode;
    readonly requestId?: undefined | WsRequestId;

    constructor(code: WsRequestErrorCode, message: string, requestId?: WsRequestId) {
        super(message);
        this.name = "WsRequestError";
        this.code = code;
        if (requestId !== undefined) {
            this.requestId = requestId;
        }
    }
}

/** True when `error` represents an aborted `fetch` or operation. */
export function isAbortError(error: unknown): boolean {
    return Value.Check(AbortErrorSchema, error);
}
