import type { CatalogStreamMessage } from "@pivia/protocol";

import type { WsChannelContext } from "../ws/route.ts";
import type { SessionCatalog } from "./catalog.ts";
import type { CatalogRow } from "./pending.ts";

import { OutboundQueue } from "../ws/queue.ts";
import { CatalogPending } from "./pending.ts";

/** Mounted workspace catalog subscription on one client WebSocket. */
export interface WorkspaceChannel {
    dispose(): void;
}

/** Attach the live session catalog stream to a client WebSocket channel. */
export function attachWorkspaceChannel(
    context: WsChannelContext<CatalogStreamMessage>,
    catalog: SessionCatalog,
): WorkspaceChannel {
    let disposed = false;
    // A row carries the whole summary and one row per session is enough, so this stream can never
    // fall behind: no queue size limit and no replacement snapshot are configured.
    const queue = new OutboundQueue<CatalogRow>({
        channel: context,
        onError: (error) => {
            context.logger.warn({ err: error }, "failed to write a catalog message");
        },
        pending: new CatalogPending(),
    });
    const detach = catalog.attach((message) => {
        if (message.type === "catalog:snapshot") {
            // The first message of every attachment has no backlog, so write it at once.
            context.send(message);
            return;
        }
        queue.push(message);
    });

    return {
        dispose() {
            if (disposed) {
                return;
            }
            disposed = true;
            queue.dispose();
            detach();
        },
    };
}
