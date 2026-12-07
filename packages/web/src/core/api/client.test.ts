import type { CatalogStreamMessage, SessionStreamMessage, WsErrorMessage } from "@pivia/protocol";

import { describe, expect, it, vi } from "vitest";

import type { WsSocketLike } from "./ws";

import { createPiviaClient } from "./client";
import { normalizeHostAddress } from "./host";

describe("createPiviaClient", () => {
    it("routes catalog, session, and ws:error stream messages to subscribers", async () => {
        let activeSocket: undefined | WsSocketLike;
        const fetchMock = vi
            .fn<typeof fetch>()
            .mockResolvedValue(
                new Response(JSON.stringify({ hostId: "host-1", status: "ok", version: "0.1.0" }), { status: 200 }),
            );

        const client = createPiviaClient({
            fetchImpl: fetchMock,
            getHost: () => normalizeHostAddress("localhost:3000"),
            getToken: () => "tok",
            wsOptions: {
                createSocket: () => {
                    activeSocket = {
                        close: vi.fn(),
                        onclose: null,
                        onerror: null,
                        onmessage: null,
                        onopen: null,
                        readyState: 1,
                        send: vi.fn(),
                    };
                    return activeSocket;
                },
            },
        });

        await expect(client.health()).resolves.toEqual({ hostId: "host-1", status: "ok", version: "0.1.0" });

        const catalogMessages: CatalogStreamMessage[] = [];
        const sessionMessages: SessionStreamMessage[] = [];
        const wsErrors: WsErrorMessage[] = [];

        const unsubCatalog = client.subscribeCatalog((msg) => catalogMessages.push(msg));
        const unsubSession = client.subscribeSession((msg) => sessionMessages.push(msg));
        const unsubError = client.subscribeWsError((msg) => wsErrors.push(msg));

        client.connectSocket();
        activeSocket!.onopen?.({});

        activeSocket!.onmessage?.({
            data: JSON.stringify({
                snapshot: { sessions: [], updatedAtMs: 123 },
                type: "catalog:snapshot",
            }),
        });
        activeSocket!.onmessage?.({
            data: JSON.stringify({ message: "Closed", sessionId: "s1", type: "session:closed" }),
        });
        activeSocket!.onmessage?.({
            data: JSON.stringify({ message: "Closed", sessionId: "s2", type: "session:closed" }),
        });
        activeSocket!.onmessage?.({
            data: JSON.stringify({ code: "invalid_request", message: "Bad frame", type: "ws:error" }),
        });

        expect(catalogMessages).toHaveLength(1);
        expect(sessionMessages).toHaveLength(2);
        expect(wsErrors).toHaveLength(1);

        unsubCatalog();
        unsubSession();
        unsubError();
        client.disconnectSocket();
    });
});
