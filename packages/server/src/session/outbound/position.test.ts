import type { SessionStreamMessage, SessionTranscript } from "@pivia/protocol";

import { describe, expect, it } from "vitest";

import { parseSessionPosition, positionAfter, sessionPositionQuery, UNKNOWN_SESSION_POSITION } from "./position.ts";

const SESSION_ID = "session";
const VERSION = "3:1.7.0";

function entry(id: string) {
    return {
        id,
        parentId: null,
        thinkingLevel: "off",
        timestamp: "2026-01-01T00:00:00.000Z",
        type: "thinking_level_change" as const,
    };
}

function transcript(mode: "appended" | "full", ids: readonly string[]): SessionTranscript {
    return {
        entries: { data: ids.map(entry), mode: "inline" },
        entriesVersion: VERSION,
        leafId: ids.at(-1) ?? null,
        mode,
    };
}

function transcriptMessage(value: SessionTranscript): SessionStreamMessage {
    return { sessionId: SESSION_ID, transcript: value, type: "session:transcript" };
}

describe("parseSessionPosition", () => {
    it("reads a complete cursor from the attach query", () => {
        expect(parseSessionPosition({ entriesVersion: VERSION, since: "e1" })).toEqual({
            entriesVersion: VERSION,
            kind: "known",
            since: "e1",
        });
    });

    it("treats a half cursor as unknown, because the full transcript is the safe answer", () => {
        expect(parseSessionPosition({ since: "e1" })).toEqual(UNKNOWN_SESSION_POSITION);
        expect(parseSessionPosition({ entriesVersion: VERSION })).toEqual(UNKNOWN_SESSION_POSITION);
        expect(parseSessionPosition({})).toEqual(UNKNOWN_SESSION_POSITION);
    });
});

describe("positionAfter", () => {
    it("moves to the last entry the socket was handed", () => {
        const position = positionAfter(
            UNKNOWN_SESSION_POSITION,
            transcriptMessage(transcript("appended", ["e2", "e3"])),
        );

        expect(position).toEqual({ entriesVersion: VERSION, kind: "known", since: "e3" });
    });

    it("keeps the position when an appended slice carries no entry", () => {
        const known = { entriesVersion: VERSION, kind: "known", since: "e3" } as const;

        // Branch navigation moves `leafId` without appending anything.
        expect(positionAfter(known, transcriptMessage(transcript("appended", [])))).toEqual(known);
    });

    it("moves to the tail of a full transcript, which the client replaced", () => {
        const position = positionAfter(UNKNOWN_SESSION_POSITION, transcriptMessage(transcript("full", ["e1", "e2"])));

        expect(position).toEqual({ entriesVersion: VERSION, kind: "known", since: "e2" });
    });

    it("forgets the position when a slice was fetched over HTTP", () => {
        const known = { entriesVersion: VERSION, kind: "known", since: "e3" } as const;

        // Nothing proves that the fetch arrived, so the next replacement carries a full transcript.
        const fetched = { ...transcript("appended", []), entries: { mode: "fetch" as const } };
        expect(positionAfter(known, transcriptMessage(fetched))).toEqual(UNKNOWN_SESSION_POSITION);
    });

    it("forgets the position when the runtime replaced its session", () => {
        const known = { entriesVersion: VERSION, kind: "known", since: "e3" } as const;

        expect(
            positionAfter(known, { nextSessionId: "other", sessionId: SESSION_ID, type: "session:replaced" }),
        ).toEqual(UNKNOWN_SESSION_POSITION);
    });

    it("ignores messages that cannot move the transcript", () => {
        const known = { entriesVersion: VERSION, kind: "known", since: "e3" } as const;

        expect(positionAfter(known, { id: "ui-1", sessionId: SESSION_ID, type: "session:ui-resolved" })).toEqual(known);
    });
});

describe("sessionPositionQuery", () => {
    it("asks for the entries a known position is missing", () => {
        expect(sessionPositionQuery({ entriesVersion: VERSION, kind: "known", since: "e3" })).toEqual({
            entriesVersion: VERSION,
            since: "e3",
        });
    });

    it("asks for a full transcript when the position is unknown", () => {
        expect(sessionPositionQuery(UNKNOWN_SESSION_POSITION)).toEqual({});
    });
});
