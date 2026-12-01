import type { CatalogStreamMessage, SessionSummary } from "@pivia/protocol";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WsChannelContext } from "../ws/route.ts";
import type { SessionCatalog } from "./catalog.ts";

import { createLogger } from "../logger.ts";
import { DEFAULT_QUEUE_FRAME_MS } from "../ws/queue.ts";
import { attachWorkspaceChannel } from "./ws.ts";

const SILENT_LOGGER = createLogger({ level: "silent" });

function createFakeCatalog(): {
    catalog: SessionCatalog;
    detachCalls: () => number;
    emit: (message: CatalogStreamMessage) => void;
} {
    let listener: ((message: CatalogStreamMessage) => void) | undefined;
    let detaches = 0;
    const catalog = {
        attach(nextListener: (message: CatalogStreamMessage) => void) {
            listener = nextListener;
            return () => {
                detaches += 1;
                listener = undefined;
            };
        },
    } as unknown as SessionCatalog;
    return {
        catalog,
        detachCalls: () => detaches,
        emit: (message) => {
            listener?.(message);
        },
    };
}

function createFakeContext(): {
    context: WsChannelContext<CatalogStreamMessage>;
    sent: CatalogStreamMessage[];
} {
    const sent: CatalogStreamMessage[] = [];
    const context: WsChannelContext<CatalogStreamMessage> = {
        isOpen: true,
        logger: SILENT_LOGGER,
        send(message) {
            sent.push(message);
        },
        sendError() {},
        writable: true,
    };
    return { context, sent };
}

function makeSummary(id: string, runtimeState: SessionSummary["runtimeState"] = "idle"): SessionSummary {
    return {
        attachedClients: 0,
        createdAtMs: 0,
        cwd: "/repo",
        firstMessage: `first ${id}`,
        id,
        name: null,
        runtimeState,
    };
}

describe("attachWorkspaceChannel", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("writes the initial snapshot immediately and batches subsequent updates per frame", () => {
        const { context, sent } = createFakeContext();
        const { catalog, emit } = createFakeCatalog();
        const channel = attachWorkspaceChannel(context, catalog);

        const snapshot: CatalogStreamMessage = {
            snapshot: { sessions: [makeSummary("s1")], updatedAtMs: 10 },
            type: "catalog:snapshot",
        };
        emit(snapshot);
        expect(sent).toEqual([snapshot]);

        emit({ session: makeSummary("s1", "streaming"), type: "catalog:upsert" });
        emit({ session: makeSummary("s1", "idle"), type: "catalog:upsert" });
        emit({ id: "s2", type: "catalog:remove" });
        expect(sent).toHaveLength(1);

        vi.advanceTimersByTime(DEFAULT_QUEUE_FRAME_MS);
        expect(sent).toEqual([
            snapshot,
            { session: makeSummary("s1", "idle"), type: "catalog:upsert" },
            { id: "s2", type: "catalog:remove" },
        ]);

        channel.dispose();
    });

    it("detaches from the catalog and drops queued updates once disposed", () => {
        const { context, sent } = createFakeContext();
        const { catalog, detachCalls, emit } = createFakeCatalog();
        const channel = attachWorkspaceChannel(context, catalog);

        emit({ session: makeSummary("s1"), type: "catalog:upsert" });
        channel.dispose();
        channel.dispose();
        vi.advanceTimersByTime(DEFAULT_QUEUE_FRAME_MS);

        expect(detachCalls()).toBe(1);
        expect(sent).toEqual([]);
    });
});
