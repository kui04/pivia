import type { SessionSnapshot, SessionStreamMessage, SessionTranscriptQuery } from "@pivia/protocol";

import type { Sender } from "../../ws/socket.ts";

import { OutboundQueue } from "../../ws/queue.ts";
import { SessionPending } from "./pending.ts";
import { parseSessionPosition, positionAfter, type SessionPosition, sessionPositionQuery } from "./position.ts";

/** Pending messages above which one client is considered unable to catch up. */
export const MAX_OUTBOX_QUEUED_MESSAGES = 1024;

/** Options for {@link SessionOutbox}. */
export interface SessionOutboxOptions {
    readonly channel: Sender<SessionStreamMessage>;
    /** Receives an error thrown while a message is written; the stream keeps going. */
    readonly onError?: ((error: unknown) => void) | undefined;
    /** Resume position the client sent on the attach request. */
    readonly query: SessionTranscriptQuery;
    /** Builds the snapshot that replaces a dropped backlog, from where the client actually is. */
    readonly snapshot: (query: SessionTranscriptQuery) => SessionStreamMessage;
}

/**
 * One client's view of one session, and the way back when it falls behind.
 *
 * The queue decides when a message may be written; this class keeps the one piece of state that
 * outlives a single message, which is where the client got to. A client that falls too far behind
 * therefore receives a snapshot with only the entries it is missing, without detaching.
 */
export class SessionOutbox {
    #position: SessionPosition;
    readonly #queue: OutboundQueue<SessionStreamMessage>;

    constructor(options: SessionOutboxOptions) {
        this.#position = parseSessionPosition(options.query);
        this.#queue = new OutboundQueue({
            channel: options.channel,
            onError: options.onError,
            pending: new SessionPending(),
            recovery: {
                maxQueuedMessages: MAX_OUTBOX_QUEUED_MESSAGES,
                resync: () => options.snapshot(sessionPositionQuery(this.#position)),
                written: (message) => {
                    this.#position = positionAfter(this.#position, message);
                },
            },
        });
    }

    /** Deliver what still waits, then stop for good; a closed notification must not overtake it. */
    close(): void {
        this.#queue.close();
    }

    /** Drop what still waits, then stop for good; the client is gone. */
    dispose(): void {
        this.#queue.dispose();
    }

    /** Queue one message for the next frame. */
    push(message: SessionStreamMessage): void {
        this.#queue.push(message);
    }

    /**
     * Advance the tracked cursor using a snapshot sent through an RPC reply (`session:attached` or
     * `session:created`), so backlog recovery never resends entries the client already received.
     */
    recordSnapshot(snapshot: SessionSnapshot): void {
        this.#position = positionAfter(this.#position, {
            sessionId: snapshot.sessionId,
            snapshot,
            type: "session:snapshot",
        });
    }

    /** Write one message now, bypassing the frame queue. */
    write(message: SessionStreamMessage): void {
        this.#queue.write(message);
    }
}
