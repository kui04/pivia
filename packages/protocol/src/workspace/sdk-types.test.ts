import type { SessionInfo } from "@earendil-works/pi-coding-agent";
import type { Static } from "typebox";

import { describe, expectTypeOf, it } from "vitest";

import type { SessionSummary, SessionSummarySchema } from "./summary.ts";

type SessionSummaryFromSchema = Static<typeof SessionSummarySchema>;

describe("workspace protocol types", () => {
    it("keeps the schema and the SDK-derived summary type identical field by field", () => {
        expectTypeOf<SessionSummaryFromSchema>().toExtend<SessionSummary>();
        expectTypeOf<SessionSummary>().toExtend<SessionSummaryFromSchema>();
        expectTypeOf<SessionSummaryFromSchema>().toExtend<Pick<SessionInfo, "cwd" | "firstMessage">>();
    });

    it("keeps the normalized session info fields tied to the SDK row", () => {
        expectTypeOf<SessionSummary["name"]>().toExtend<NonNullable<SessionInfo["name"]> | null>();
        expectTypeOf<SessionSummary["createdAtMs"]>().toExtend<ReturnType<SessionInfo["created"]["getTime"]>>();
    });
});
