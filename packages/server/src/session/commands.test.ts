import { fauxAssistantMessage } from "@earendil-works/pi-ai/compat";
import { afterEach, describe, expect, it } from "vitest";

import type { FauxSession } from "../testing/session.ts";

import { createFauxSession } from "../testing/session.ts";
import { executeSessionCommand } from "./commands.ts";

describe("executeSessionCommand", () => {
    const sessions: FauxSession[] = [];

    /** A session whose model answers from a script, so no run touches the network. */
    const open = async (): Promise<FauxSession> => {
        const faux = await createFauxSession({
            responses: [fauxAssistantMessage("ok"), fauxAssistantMessage("summary")],
        });
        sessions.push(faux);
        return faux;
    };

    afterEach(async () => {
        for (const faux of sessions.splice(0)) {
            await faux.session.waitForIdle();
            faux.session.dispose();
        }
    });

    it("reports a prompt as started and lets the run continue", async () => {
        const faux = await open();

        await expect(executeSessionCommand(faux.session, { message: "hello", type: "prompt" })).resolves.toEqual({
            disposition: "started",
            type: "prompt",
        });
    });

    it("queues a steer and reports it", async () => {
        const faux = await open();

        await expect(executeSessionCommand(faux.session, { message: "look", type: "steer" })).resolves.toEqual({
            disposition: "queued",
            type: "steer",
        });
    });

    it("queues a follow-up and reports it", async () => {
        const faux = await open();

        await expect(executeSessionCommand(faux.session, { message: "later", type: "follow_up" })).resolves.toEqual({
            disposition: "queued",
            type: "follow_up",
        });
    });

    it("returns the queued messages it clears", async () => {
        const faux = await open();
        await executeSessionCommand(faux.session, { message: "look", type: "steer" });
        await executeSessionCommand(faux.session, { message: "later", type: "follow_up" });

        await expect(executeSessionCommand(faux.session, { type: "clear_queue" })).resolves.toEqual({
            followUp: ["later"],
            steering: ["look"],
            type: "clear_queue",
        });
    });

    it("renames the session with the value trimmed", async () => {
        const faux = await open();

        await executeSessionCommand(faux.session, { name: "  named  ", type: "set_session_name" });

        expect(faux.session.sessionName).toBe("named");
    });

    it("sets the thinking level", async () => {
        const faux = await open();

        await expect(
            executeSessionCommand(faux.session, { level: "off", type: "set_thinking_level" }),
        ).resolves.toEqual({ type: "set_thinking_level" });
        expect(faux.session.thinkingLevel).toBe("off");
    });

    it("selects a configured model and reports its public identity", async () => {
        const faux = await open();

        const result = await executeSessionCommand(faux.session, {
            modelId: faux.model.id,
            provider: faux.model.provider,
            type: "set_model",
        });

        expect(result).toEqual({
            model: {
                contextWindow: faux.model.contextWindow,
                id: faux.model.id,
                name: faux.model.name,
                provider: faux.model.provider,
                reasoning: faux.model.reasoning,
            },
            type: "set_model",
        });
        expect(faux.session.model?.id).toBe(faux.model.id);
    });

    it("rejects an unknown model with the wording Pi uses", async () => {
        const faux = await open();

        await expect(
            executeSessionCommand(faux.session, { modelId: "nope", provider: "nope", type: "set_model" }),
        ).rejects.toThrow("Model not found: nope/nope");
    });

    it("aborts a session with no run", async () => {
        const faux = await open();

        await expect(executeSessionCommand(faux.session, { type: "abort" })).resolves.toEqual({ type: "abort" });
    });
});
