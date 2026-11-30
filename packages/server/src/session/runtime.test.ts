import type { RpcExtensionUIRequest } from "@earendil-works/pi-coding-agent";

import { SessionManager } from "@earendil-works/pi-coding-agent";
import { SESSION_TRANSCRIPT_INLINE_MAX_BYTES, SessionStateSchema } from "@pivia/protocol";
import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";

import type { SessionRuntimeEvent, SessionRuntimeHooks } from "./runtime.ts";

import { createSessionFixture } from "../testing/session.ts";
import { SESSION_ENTRIES_VERSION, SessionRuntime } from "./runtime.ts";

/** The last extension UI request of one method that the runtime published. */
function lastUiRequest(
    events: readonly SessionRuntimeEvent[],
    method: RpcExtensionUIRequest["method"],
): RpcExtensionUIRequest {
    const request = events
        .flatMap((event) => (event.type === "ui-request" ? [event.request] : []))
        .filter((published) => published.method === method)
        .at(-1);
    if (request === undefined) {
        throw new Error(`The runtime published no ${method} request.`);
    }
    return request;
}

async function openFixture(hooks?: SessionRuntimeHooks): Promise<{ runtime: SessionRuntime; sessionId: string }> {
    const fixture = createSessionFixture();
    const manager = SessionManager.open(fixture.path, fixture.sessionDir);
    const runtime = await SessionRuntime.open({
        agentDir: fixture.agentDir,
        cwd: fixture.cwd,
        ...(hooks === undefined ? {} : { hooks }),
        manager,
    });
    return { runtime, sessionId: fixture.id };
}

/** Let queued microtasks and timers run, so a broadcast scheduled by an append has landed. */
async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("SessionRuntime", () => {
    it("opens a session file and reports its live state", async () => {
        const { runtime, sessionId } = await openFixture();

        try {
            expect(runtime.sessionId).toBe(sessionId);
            expect(runtime.isIdle).toBe(true);
            expect(Value.Check(SessionStateSchema, runtime.state())).toBe(true);
            expect(runtime.liveMessage).toBeNull();
        } finally {
            await runtime.dispose();
        }
    });

    it("publishes an extension dialog and answers it through the bridge", async () => {
        const { runtime } = await openFixture();
        const events: SessionRuntimeEvent[] = [];
        runtime.subscribe((event) => {
            events.push(event);
        });

        try {
            const answer = runtime.ui.uiContext.confirm("Delete?", "This cannot be undone.");
            const request = lastUiRequest(events, "confirm");

            expect(runtime.ui.pendingDialogs().map((dialog) => dialog.id)).toEqual([request.id]);
            expect(runtime.ui.respond({ confirmed: true, id: request.id, type: "extension_ui_response" })).toBe(true);

            await expect(answer).resolves.toBe(true);
            expect(events).toContainEqual({ id: request.id, type: "ui-resolved" });
            expect(runtime.ui.pendingDialogs()).toEqual([]);
        } finally {
            await runtime.dispose();
        }
    });

    it("drops the chrome of the session it replaces", async () => {
        const { runtime } = await openFixture();

        try {
            runtime.ui.uiContext.setStatus("build", "running");
            expect(runtime.ui.uiState().statuses).toContainEqual({ key: "build", text: "running" });

            const result = await runtime.newSession();

            expect(result.cancelled).toBe(false);
            expect(runtime.ui.uiState()).toEqual({ statuses: [], title: null, widgets: [] });
        } finally {
            await runtime.dispose();
        }
    });

    it("cancels a pending dialog when it releases the session", async () => {
        const { runtime } = await openFixture();

        const answer = runtime.ui.uiContext.confirm("Delete?", "This cannot be undone.");
        await runtime.dispose();

        await expect(answer).resolves.toBe(false);
    });

    it("answers a transcript from the file it opened", async () => {
        const { runtime } = await openFixture();

        try {
            const transcript = runtime.transcript({}, SESSION_TRANSCRIPT_INLINE_MAX_BYTES);

            expect(transcript.mode).toBe("full");
            expect(transcript.entriesVersion).toBe(SESSION_ENTRIES_VERSION);
            expect(transcript.entries.mode).toBe("inline");
            const entries = transcript.entries.mode === "inline" ? transcript.entries.data : [];
            expect(entries.some((entry) => entry.type === "message")).toBe(true);
        } finally {
            await runtime.dispose();
        }
    });

    it("broadcasts an entry that the SDK writes without an event", async () => {
        const { runtime } = await openFixture();
        const events: SessionRuntimeEvent[] = [];
        runtime.subscribe((event) => {
            events.push(event);
        });

        try {
            runtime.session.setSessionName("named");
            await settle();

            const transcript = events.find((event) => event.type === "transcript");
            expect(transcript).toBeDefined();
            expect(transcript?.type === "transcript" ? transcript.transcript.mode : null).toBe("appended");
            const entries =
                transcript?.type === "transcript" && transcript.transcript.entries.mode === "inline"
                    ? transcript.transcript.entries.data
                    : [];
            expect(entries.map((entry) => entry.type)).toEqual(["session_info"]);
        } finally {
            await runtime.dispose();
        }
    });

    it("reports a state change that no session event announces", async () => {
        const { runtime } = await openFixture();
        const events: SessionRuntimeEvent[] = [];
        runtime.subscribe((event) => {
            events.push(event);
        });

        try {
            runtime.session.setAutoCompactionEnabled(false);
            // Naming the session appends an entry, which wakes the flush and carries the pending
            // state change with it; the same wake-up is what reports an extension's `setModel`.
            runtime.session.setSessionName("named");
            await settle();

            const reported = events.find((event) => event.type === "state");
            expect(reported?.type === "state" ? reported.state.autoCompactionEnabled : null).toBe(false);
            expect(events.some((event) => event.type === "transcript")).toBe(true);
        } finally {
            await runtime.dispose();
        }
    });

    it("recomputes the context estimate only when its inputs change", async () => {
        const { runtime } = await openFixture();
        const session = runtime.session;
        const original = session.getContextUsage.bind(session);
        let calls = 0;
        session.getContextUsage = () => {
            calls += 1;
            return original();
        };

        try {
            runtime.flush();
            await settle();
            expect(calls).toBe(0);

            session.setSessionName("named");
            await settle();
            expect(calls).toBe(1);

            runtime.flush();
            await settle();
            expect(calls).toBe(1);
        } finally {
            await runtime.dispose();
        }
    });

    it("keeps subscribers across a replacement and reports the new id", async () => {
        const { runtime, sessionId } = await openFixture();
        const seen: string[] = [];
        runtime.subscribe((event) => {
            if (event.type === "replaced") {
                seen.push(event.sessionId);
            }
        });

        try {
            const result = await runtime.newSession();
            await settle();

            expect(result.cancelled).toBe(false);
            expect(runtime.sessionId).not.toBe(sessionId);
            expect(seen).toEqual([runtime.sessionId]);

            const transcript = runtime.transcript({}, SESSION_TRANSCRIPT_INLINE_MAX_BYTES);
            expect(transcript.entries.mode).toBe("inline");
            const entries = transcript.entries.mode === "inline" ? transcript.entries.data : [];
            expect(entries.some((entry) => entry.type === "message")).toBe(false);
        } finally {
            await runtime.dispose();
        }
    });

    it("forks at an entry and reports the forked session", async () => {
        const { runtime } = await openFixture();
        const seen: string[] = [];
        runtime.subscribe((event) => {
            if (event.type === "replaced") {
                seen.push(event.sessionId);
            }
        });

        try {
            const firstEntry = runtime.session.sessionManager.getEntries()[0];
            if (firstEntry === undefined) {
                throw new Error("The fixture session has no entry to fork at.");
            }
            const result = await runtime.fork(firstEntry.id, { position: "at" });
            await settle();

            expect(result.cancelled).toBe(false);
            expect(seen).toEqual([runtime.sessionId]);
            const transcript = runtime.transcript({}, SESSION_TRANSCRIPT_INLINE_MAX_BYTES);
            const entries = transcript.entries.mode === "inline" ? transcript.entries.data : [];
            expect(entries.filter((entry) => entry.type === "message")).toHaveLength(1);
        } finally {
            await runtime.dispose();
        }
    });

    it("releases once and stops reporting afterwards", async () => {
        const { runtime } = await openFixture();
        const events: SessionRuntimeEvent[] = [];
        runtime.subscribe((event) => {
            events.push(event);
        });

        await runtime.dispose();
        await runtime.dispose();
        const count = events.length;
        runtime.flush();
        await settle();

        expect(events).toHaveLength(count);
    });
});
