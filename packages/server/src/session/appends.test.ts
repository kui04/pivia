import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";

import { observeSessionAppends, SESSION_APPEND_METHODS } from "./appends.ts";

describe("observeSessionAppends", () => {
    it("can wrap every method the protocol relies on", () => {
        const manager = SessionManager.inMemory("/repo/pivia");
        const missing = SESSION_APPEND_METHODS.filter(
            (methodName) => typeof (manager as unknown as Record<string, unknown>)[methodName] !== "function",
        );

        expect(missing).toEqual([]);
    });

    it("reports an append that emits no session event", () => {
        const manager = SessionManager.inMemory("/repo/pivia");
        let appends = 0;
        const stop = observeSessionAppends(manager, () => {
            appends += 1;
        });

        manager.appendModelChange("anthropic", "claude-sonnet-4");
        manager.appendLabelChange(manager.getLeafId() ?? "missing", "review later");

        expect(appends).toBe(2);
        stop();
    });

    it("restores every method when it stops", () => {
        const manager = SessionManager.inMemory("/repo/pivia");
        let appends = 0;
        const stop = observeSessionAppends(manager, () => {
            appends += 1;
        });

        stop();
        manager.appendModelChange("anthropic", "claude-sonnet-4");

        expect(appends).toBe(0);
        // The wrapper was the only own property; the original method is back on the prototype.
        expect(Object.hasOwn(manager, "appendModelChange")).toBe(false);
    });

    it("keeps the SDK receiver, so private state still works", () => {
        const manager = SessionManager.inMemory("/repo/pivia");
        const stop = observeSessionAppends(manager, () => {});

        manager.appendModelChange("anthropic", "claude-sonnet-4");

        expect(manager.getEntries()).toHaveLength(1);
        stop();
    });
});
