import type { ExtensionUIContext, RpcExtensionUIRequest } from "@earendil-works/pi-coding-agent";

import { afterEach, describe, expect, it, vi } from "vitest";

import { SessionUiBridge, type SessionUiBridgeEvent } from "./ui.ts";

function createBridge(): { bridge: SessionUiBridge; events: SessionUiBridgeEvent[] } {
    const events: SessionUiBridgeEvent[] = [];
    return { bridge: new SessionUiBridge({ onEvent: (event) => events.push(event) }), events };
}

/** The single request the bridge published, so a test can read its id. */
function onlyRequest(events: readonly SessionUiBridgeEvent[]): RpcExtensionUIRequest {
    const [request] = requestEvents(events);
    if (request === undefined) {
        throw new Error("The bridge published no request.");
    }
    return request;
}

/** Requests the bridge published, in order. */
function requestEvents(events: readonly SessionUiBridgeEvent[]): RpcExtensionUIRequest[] {
    return events.flatMap((event) => (event.type === "request" ? [event.request] : []));
}

/** Ids of the dialogs the bridge reported as resolved, in order. */
function resolvedIds(events: readonly SessionUiBridgeEvent[]): string[] {
    return events.flatMap((event) => (event.type === "resolved" ? [event.id] : []));
}

describe("SessionUiBridge", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("keeps the chrome an extension set and publishes every call", () => {
        const { bridge, events } = createBridge();
        const ui = bridge.uiContext;

        ui.setStatus("build", "running");
        ui.setWidget("notes", ["line 1", "line 2"], { placement: "belowEditor" });
        ui.setTitle("pivia");
        ui.notify("saved", "info");

        expect(bridge.uiState()).toEqual({
            statuses: [{ key: "build", text: "running" }],
            title: "pivia",
            widgets: [{ key: "notes", lines: ["line 1", "line 2"], placement: "belowEditor" }],
        });
        expect(requestEvents(events)).toEqual([
            expect.objectContaining({ method: "setStatus", statusKey: "build", statusText: "running" }),
            expect.objectContaining({
                method: "setWidget",
                widgetKey: "notes",
                widgetLines: ["line 1", "line 2"],
                widgetPlacement: "belowEditor",
            }),
            expect.objectContaining({ method: "setTitle", title: "pivia" }),
            expect.objectContaining({ message: "saved", method: "notify", notifyType: "info" }),
        ]);
        // None of these wait for an answer.
        expect(bridge.pendingDialogs()).toEqual([]);
    });

    it("defaults a widget to the placement the SDK uses", () => {
        const { bridge, events } = createBridge();

        bridge.uiContext.setWidget("notes", ["line 1"]);

        expect(bridge.uiState().widgets).toEqual([{ key: "notes", lines: ["line 1"], placement: "aboveEditor" }]);
        expect(requestEvents(events)[0]).not.toHaveProperty("widgetPlacement");
    });

    it("removes a status and a widget that the extension clears", () => {
        const { bridge } = createBridge();
        const ui = bridge.uiContext;

        ui.setStatus("build", "running");
        ui.setWidget("notes", ["line 1"]);
        ui.setStatus("build", undefined);
        ui.setWidget("notes", undefined);

        expect(bridge.uiState()).toEqual({ statuses: [], title: null, widgets: [] });
    });

    it("ignores a widget component factory, which needs a terminal", () => {
        const { bridge, events } = createBridge();
        const factory = (() => ({ dispose() {} })) as unknown as Parameters<ExtensionUIContext["setWidget"]>[1];

        bridge.uiContext.setWidget("notes", factory);

        expect(bridge.uiState().widgets).toEqual([]);
        expect(events).toEqual([]);
    });

    it("holds a select dialog until a client answers it", async () => {
        const { bridge, events } = createBridge();

        const answer = bridge.uiContext.select("Pick one", ["a", "b"]);
        const request = onlyRequest(events);

        expect(request).toEqual(expect.objectContaining({ method: "select", options: ["a", "b"], title: "Pick one" }));
        expect(bridge.pendingDialogs()).toHaveLength(1);

        expect(bridge.respond({ id: request.id, type: "extension_ui_response", value: "b" })).toBe(true);

        await expect(answer).resolves.toBe("b");
        expect(bridge.pendingDialogs()).toEqual([]);
        expect(resolvedIds(events)).toEqual([request.id]);
    });

    it("gives every dialog its own id", () => {
        const { bridge, events } = createBridge();

        void bridge.uiContext.select("Pick one", ["a"]);
        void bridge.uiContext.input("Name");

        const ids = requestEvents(events).map((request) => request.id);
        expect(new Set(ids).size).toBe(2);
        expect(bridge.pendingDialogs()).toHaveLength(2);
    });

    it("reads a cancelled confirm dialog as false", async () => {
        const { bridge, events } = createBridge();

        const answer = bridge.uiContext.confirm("Delete?", "This cannot be undone.");
        const request = onlyRequest(events);
        expect(request).toEqual(
            expect.objectContaining({ message: "This cannot be undone.", method: "confirm", title: "Delete?" }),
        );

        bridge.respond({ cancelled: true, id: request.id, type: "extension_ui_response" });

        await expect(answer).resolves.toBe(false);
    });

    it("refuses an answer for an id that is not pending", () => {
        const { bridge } = createBridge();

        expect(bridge.respond({ id: "unknown", type: "extension_ui_response", value: "a" })).toBe(false);
    });

    it("resolves a dialog whose signal was already aborted without publishing it", async () => {
        const { bridge, events } = createBridge();
        const controller = new AbortController();
        controller.abort();

        await expect(
            bridge.uiContext.select("Pick one", ["a"], { signal: controller.signal }),
        ).resolves.toBeUndefined();

        expect(events).toEqual([]);
    });

    it("resolves a pending dialog when the extension aborts it", async () => {
        const { bridge, events } = createBridge();
        const controller = new AbortController();

        const answer = bridge.uiContext.input("Name", "type here", { signal: controller.signal });
        const request = onlyRequest(events);
        controller.abort();

        await expect(answer).resolves.toBeUndefined();
        expect(resolvedIds(events)).toEqual([request.id]);
        expect(bridge.pendingDialogs()).toEqual([]);
    });

    it("resolves an expired dialog with its default", async () => {
        vi.useFakeTimers();
        const { bridge, events } = createBridge();

        const answer = bridge.uiContext.select("Pick one", ["a"], { timeout: 5000 });
        const request = onlyRequest(events);
        await vi.advanceTimersByTimeAsync(5000);

        await expect(answer).resolves.toBeUndefined();
        expect(resolvedIds(events)).toEqual([request.id]);
        expect(bridge.pendingDialogs()).toEqual([]);
    });

    it("drops the chrome and cancels every dialog when the session is replaced", async () => {
        const { bridge, events } = createBridge();
        const ui = bridge.uiContext;
        ui.setTitle("pivia");
        ui.setWidget("notes", ["line 1"]);
        const confirm = ui.confirm("Delete?", "This cannot be undone.");
        const input = ui.input("Name");
        const pendingIds = bridge.pendingDialogs().map((dialog) => dialog.id);

        bridge.reset();

        await expect(confirm).resolves.toBe(false);
        await expect(input).resolves.toBeUndefined();
        expect(bridge.uiState()).toEqual({ statuses: [], title: null, widgets: [] });
        expect(bridge.pendingDialogs()).toEqual([]);
        expect(resolvedIds(events)).toEqual(pendingIds);
    });
});
