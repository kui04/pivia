import { afterEach, describe, expect, it } from "vitest";

import {
    createWorkerHighlightExecutor,
    highlight,
    type HighlightWorkerPort,
    type HighlightWorkerRequest,
    type HighlightWorkerResponse,
    resolveLanguage,
    setHighlightExecutorForTests,
} from "./index";

describe("highlight", () => {
    it("returns undefined for an unknown grammar without loading the engine", async () => {
        await expect(highlight("const answer = 42;", "not-a-language")).resolves.toBeUndefined();
    });

    it("tokenizes code for both themes and preserves the source text", async () => {
        const code = "const answer: number = 42;\nconsole.log(answer);";
        const tokens = await highlight(code, "ts");

        expect(tokens).toBeDefined();

        const reconstructed = (tokens ?? []).map((line) => line.map((token) => token.content).join("")).join("\n");

        expect(reconstructed).toBe(code);
        expect(
            (tokens ?? []).flat().some((token) => {
                const style = token.htmlStyle ?? {};
                return "--shiki-light" in style && "--shiki-dark" in style;
            }),
        ).toBe(true);
    }, 15_000);

    it("returns undefined immediately when aborted before start", async () => {
        const controller = new AbortController();
        controller.abort();
        await expect(highlight("const x = 1;", "ts", { signal: controller.signal })).resolves.toBeUndefined();
    });
});

function createFakeWorkerPort(): {
    emitError: () => void;
    emitMessage: (payload: HighlightWorkerResponse) => void;
    isTerminated: () => boolean;
    port: HighlightWorkerPort;
    sent: HighlightWorkerRequest[];
} {
    const messageListeners = new Set<(event: { readonly data: unknown }) => void>();
    const errorListeners = new Set<(event: { readonly data: unknown }) => void>();
    const sent: HighlightWorkerRequest[] = [];
    let terminated = false;

    const port: HighlightWorkerPort = {
        addEventListener(
            type: "error" | "message" | "messageerror",
            listener: (event: { readonly data: unknown }) => void,
        ) {
            if (type === "message") {
                messageListeners.add(listener);
            } else {
                errorListeners.add(listener);
            }
        },
        postMessage(message) {
            sent.push(message);
        },
        removeEventListener(
            type: "error" | "message" | "messageerror",
            listener: (event: { readonly data: unknown }) => void,
        ) {
            if (type === "message") {
                messageListeners.delete(listener);
            } else {
                errorListeners.delete(listener);
            }
        },
        terminate() {
            terminated = true;
        },
    };

    return {
        emitError() {
            for (const listener of errorListeners) {
                listener({ data: undefined });
            }
        },
        emitMessage(payload) {
            for (const listener of messageListeners) {
                listener({ data: payload });
            }
        },
        isTerminated() {
            return terminated;
        },
        port,
        sent,
    };
}

describe("createWorkerHighlightExecutor", () => {
    afterEach(() => {
        setHighlightExecutorForTests(undefined);
    });

    it("resolves tokens returned by the worker and cancels aborted in-flight jobs", async () => {
        const fake = createFakeWorkerPort();
        const executor = createWorkerHighlightExecutor(() => fake.port);
        setHighlightExecutorForTests(executor);

        const job1 = highlight("const a = 1;", "ts");
        const controller = new AbortController();
        const job2 = highlight("const b = 2;", "ts", { signal: controller.signal });

        expect(fake.sent).toEqual([
            { code: "const a = 1;", grammarId: "typescript", id: 1, kind: "highlight" },
            { code: "const b = 2;", grammarId: "typescript", id: 2, kind: "highlight" },
        ]);

        controller.abort();
        await expect(job2).resolves.toBeUndefined();
        expect(fake.sent.at(-1)).toEqual({ id: 2, kind: "cancel" });

        fake.emitMessage({
            id: 1,
            kind: "result",
            tokens: [[{ content: "const a = 1;", htmlStyle: { "--shiki-light": "#000" }, offset: 0 }]],
        });

        await expect(job1).resolves.toEqual([
            [{ content: "const a = 1;", htmlStyle: { "--shiki-light": "#000" }, offset: 0 }],
        ]);
        executor.dispose?.();
    });

    it("fails over in-flight jobs to the fallback executor when the worker errors", async () => {
        const fake = createFakeWorkerPort();
        const fallbackCalls: Array<{ code: string; grammarId: string }> = [];
        const executor = createWorkerHighlightExecutor(
            () => fake.port,
            () => ({
                execute(code, grammar) {
                    fallbackCalls.push({ code, grammarId: grammar.id });
                    return Promise.resolve([[{ content: code, offset: 0 }]]);
                },
            }),
        );
        const grammar = resolveLanguage("typescript");
        if (grammar === undefined) {
            throw new Error("The test needs the typescript grammar");
        }

        const promise = executor.execute("let x = 1;", grammar);
        fake.emitError();

        await expect(promise).resolves.toEqual([[{ content: "let x = 1;", offset: 0 }]]);
        expect(fake.isTerminated()).toBe(true);
        expect(fallbackCalls).toEqual([{ code: "let x = 1;", grammarId: "typescript" }]);
        executor.dispose?.();
    });
});
