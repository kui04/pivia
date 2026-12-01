import type { HttpErrorResponse } from "@pivia/protocol";
import type { FastifyReply } from "fastify";

/**
 * Reply with the standard error envelope on an error status.
 *
 * The status is the failure vocabulary: `404` already says "missing", `429` already says "slow
 * down". A second named vocabulary in code would restate those semantics and need its own mapping.
 *
 * @throws RangeError when `status` is not an HTTP error status, so a caller cannot publish a
 * failure under a success code.
 */
export function sendApiError(reply: FastifyReply, status: number, message: string): FastifyReply {
    if (!Number.isInteger(status) || status < 400 || status > 599) {
        throw new RangeError(`sendApiError expects an HTTP error status, received ${String(status)}.`);
    }
    const payload: HttpErrorResponse = { message };
    return reply.code(status).send(payload);
}

/**
 * Reply to a rejected WebSocket upgrade request.
 *
 * `@fastify/websocket` destroys the raw socket after the response, so without `Connection: close`
 * the client keeps the socket in its keep-alive pool and `server.close()` waits for it forever.
 */
export function sendUpgradeError(reply: FastifyReply, status: number, message: string): FastifyReply {
    reply.header("Connection", "close");
    return sendApiError(reply, status, message);
}
