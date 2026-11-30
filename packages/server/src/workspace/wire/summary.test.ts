import type { SessionInfo } from "@earendil-works/pi-coding-agent";

import { SessionSummarySchema } from "@pivia/protocol";
import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";

import { toSessionSummary } from "./summary.ts";

const CREATED = new Date("2026-01-02T03:04:05.000Z");
const MODIFIED = new Date("2026-01-03T04:05:06.000Z");

function sessionInfo(overrides: Partial<SessionInfo> = {}): SessionInfo {
    return {
        allMessagesText: "hello world",
        created: CREATED,
        cwd: "/repo/pivia",
        firstMessage: "hello world",
        id: "01a22aea-8c06-7036-9eca-38acba6542f6",
        messageCount: 2,
        modified: MODIFIED,
        path: "/home/user/.pi/agent/sessions/-repo-pivia/2026-01-02T03-04-05-000Z_01a22aea.jsonl",
        ...overrides,
    };
}

describe("toSessionSummary", () => {
    it("projects the SDK row onto a valid wire summary", () => {
        const summary = toSessionSummary(sessionInfo({ name: "fix tests" }));

        expect(summary).toEqual({
            attachedClients: 0,
            createdAtMs: CREATED.getTime(),
            cwd: "/repo/pivia",
            firstMessage: "hello world",
            id: "01a22aea-8c06-7036-9eca-38acba6542f6",
            name: "fix tests",
            runtimeState: "idle",
        });
        expect(Value.Check(SessionSummarySchema, summary)).toBe(true);
    });

    it("reports a session without a name as null instead of omitting it", () => {
        expect(toSessionSummary(sessionInfo())?.name).toBeNull();
    });

    it("skips a row whose id cannot travel on the wire", () => {
        expect(toSessionSummary(sessionInfo({ id: "../escape" }))).toBeNull();
        expect(toSessionSummary(sessionInfo({ id: "-leading-dash" }))).toBeNull();
        expect(toSessionSummary(sessionInfo({ id: "" }))).toBeNull();
    });

    it("falls back to the modification time when the stored creation time did not parse", () => {
        const unparsable = new Date("not a date");

        expect(toSessionSummary(sessionInfo({ created: unparsable }))?.createdAtMs).toBe(MODIFIED.getTime());
        expect(toSessionSummary(sessionInfo({ created: unparsable, modified: unparsable }))?.createdAtMs).toBe(0);
    });
});
