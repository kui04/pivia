import { type Grammar, resolveLanguage } from "./languages";
import {
    type HighlightJob,
    type HighlightTokenLines,
    type HighlightWorkerRequest,
    parseHighlightWorkerResponse,
} from "./protocol";

/** Strategy executing Shiki tokenization either in a Web Worker or directly as fallback. */
export interface HighlightExecutor {
    dispose?(): void;
    execute(code: string, grammar: Grammar, signal?: AbortSignal): Promise<HighlightResult>;
}

/** Options controlling cancellation of a queued {@link highlight} request. */
export interface HighlightOptions {
    /** Aborts a pending highlight when its CodeBlock unmounts or switches code/language. */
    readonly signal?: AbortSignal | undefined;
}

/** Tokens to render, or undefined when the job was aborted, cancelled, or unknown. */
export type HighlightResult = HighlightTokenLines | undefined;

/** Minimal Worker subset required by {@link createWorkerHighlightExecutor}. */
export interface HighlightWorkerPort {
    addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
    addEventListener(type: "error" | "messageerror", listener: () => void): void;
    postMessage(message: HighlightWorkerRequest): void;
    removeEventListener?(type: "message", listener: (event: { readonly data: unknown }) => void): void;
    removeEventListener?(type: "error" | "messageerror", listener: () => void): void;
    terminate?(): void;
}

interface AbortableHighlightJob extends JobCallbacks {
    readonly promise: Promise<HighlightResult>;
}

interface DirectHighlightJob extends JobCallbacks {
    readonly code: string;
    readonly grammar: Grammar;
    readonly signal: AbortSignal | undefined;
}

/** The settle and cleanup callbacks a queued highlight job carries. */
interface JobCallbacks {
    readonly cleanup: () => void;
    readonly reject: (error: unknown) => void;
    readonly resolve: (result: HighlightResult) => void;
}

interface PendingWorkerJob extends JobCallbacks {
    readonly grammar: Grammar;
    readonly request: HighlightJob;
    readonly signal: AbortSignal | undefined;
}

/**
 * Runs Shiki tokenization inside a dedicated Web Worker with transparent failover to
 * the fallback executor if worker instantiation or communication fails.
 */
export function createWorkerHighlightExecutor(
    createWorker: () => HighlightWorkerPort,
    createFallback: () => HighlightExecutor = () => createDirectHighlightExecutor(),
): HighlightExecutor {
    let worker: HighlightWorkerPort | undefined;
    let fallback: HighlightExecutor | undefined;
    let workerFailed = false;
    let nextId = 1;
    const pending = new Map<number, PendingWorkerJob>();

    function getFallback(): HighlightExecutor {
        fallback ??= createFallback();
        return fallback;
    }

    function teardownWorker(): void {
        if (worker === undefined) {
            return;
        }
        worker.removeEventListener?.("message", onMessage);
        worker.removeEventListener?.("error", onWorkerFailure);
        worker.removeEventListener?.("messageerror", onWorkerFailure);
        worker.terminate?.();
        worker = undefined;
    }

    function failoverToFallback(): void {
        if (workerFailed) {
            return;
        }
        workerFailed = true;
        teardownWorker();
        const inFlight = [...pending.values()];
        pending.clear();
        const executor = getFallback();
        for (const job of inFlight) {
            job.cleanup();
            if (job.signal?.aborted) {
                job.resolve(undefined);
                continue;
            }
            executor.execute(job.request.code, job.grammar, job.signal).then(job.resolve, job.reject);
        }
    }

    function onMessage(event: { readonly data: unknown }): void {
        const response = parseHighlightWorkerResponse(event.data);
        if (response === undefined) {
            return;
        }
        const job = pending.get(response.id);
        if (job === undefined) {
            return;
        }
        pending.delete(response.id);
        job.cleanup();

        switch (response.kind) {
            case "cancelled":
                job.resolve(undefined);
                return;
            case "error":
                job.reject(new Error(response.message));
                return;
            case "result":
                job.resolve(job.signal?.aborted ? undefined : response.tokens);
                return;
        }
    }

    function onWorkerFailure(): void {
        failoverToFallback();
    }

    function ensureWorker(): HighlightWorkerPort | undefined {
        if (workerFailed) {
            return undefined;
        }
        if (worker !== undefined) {
            return worker;
        }
        let instance: HighlightWorkerPort | undefined;
        try {
            instance = createWorker();
            instance.addEventListener("message", onMessage);
            instance.addEventListener("error", onWorkerFailure);
            instance.addEventListener("messageerror", onWorkerFailure);
            worker = instance;
            return worker;
        } catch {
            instance?.terminate?.();
            workerFailed = true;
            return undefined;
        }
    }

    return {
        dispose() {
            teardownWorker();
            for (const job of pending.values()) {
                job.cleanup();
                job.resolve(undefined);
            }
            pending.clear();
            fallback?.dispose?.();
        },
        execute(code, grammar, signal) {
            if (signal?.aborted) {
                return Promise.resolve(undefined);
            }
            const activeWorker = ensureWorker();
            if (activeWorker === undefined) {
                return getFallback().execute(code, grammar, signal);
            }

            const id = nextId;
            nextId += 1;
            const request: HighlightJob = { code, grammarId: grammar.id, id };
            const job = createAbortableHighlightJob(signal, (finishResolve) => {
                const entry = pending.get(id);
                if (entry === undefined) {
                    return;
                }
                pending.delete(id);
                entry.cleanup();
                if (!workerFailed && worker !== undefined) {
                    try {
                        worker.postMessage({ id, kind: "cancel" });
                    } catch {
                        failoverToFallback();
                    }
                }
                finishResolve(undefined);
            });

            pending.set(id, {
                cleanup: job.cleanup,
                grammar,
                reject: job.reject,
                request,
                resolve: job.resolve,
                signal,
            });

            try {
                activeWorker.postMessage({ kind: "highlight", ...request });
            } catch {
                failoverToFallback();
            }
            return job.promise;
        },
    };
}

function createAbortableHighlightJob(
    signal: AbortSignal | undefined,
    onAbort: (resolve: (result: HighlightResult) => void) => void,
): AbortableHighlightJob {
    const { promise, reject: rejectPromise, resolve: resolvePromise } = Promise.withResolvers<HighlightResult>();
    let settled = false;

    const finishResolve = (value: HighlightResult): void => {
        if (settled) {
            return;
        }
        settled = true;
        resolvePromise(value);
    };

    const finishReject = (error: unknown): void => {
        if (settled) {
            return;
        }
        settled = true;
        rejectPromise(error instanceof Error ? error : new Error(String(error)));
    };

    const handleAbort = (): void => {
        onAbort(finishResolve);
    };

    if (signal !== undefined) {
        signal.addEventListener("abort", handleAbort, { once: true });
    }

    return {
        cleanup: () => {
            signal?.removeEventListener("abort", handleAbort);
        },
        promise,
        reject: finishReject,
        resolve: finishResolve,
    };
}

/**
 * Fallback main-thread executor used in Node unit tests and if the dedicated
 * highlight Web Worker cannot start. Yields across macrotasks between queued jobs
 * so back-to-back blocks do not stack into one long main-thread task.
 */
function createDirectHighlightExecutor(scheduleTurn?: (flush: () => void) => void): HighlightExecutor {
    const queue: DirectHighlightJob[] = [];
    let draining = false;
    const schedule =
        scheduleTurn ??
        ((flush: () => void) => {
            setTimeout(flush, 0);
        });

    async function drain(): Promise<void> {
        if (draining) {
            return;
        }
        draining = true;
        try {
            while (queue.length > 0) {
                const job = queue.shift();
                if (job === undefined) {
                    continue;
                }
                await runDirectJob(job);
                if (queue.length > 0) {
                    await new Promise<void>((resolve) => {
                        schedule(resolve);
                    });
                }
            }
        } finally {
            draining = false;
            if (queue.length > 0) {
                void drain();
            }
        }
    }

    return {
        dispose() {
            while (queue.length > 0) {
                const job = queue.shift();
                if (job !== undefined) {
                    job.cleanup();
                    job.resolve(undefined);
                }
            }
        },
        execute(code, grammar, signal) {
            if (signal?.aborted) {
                return Promise.resolve(undefined);
            }
            const job = createAbortableHighlightJob(signal, (finishResolve) => {
                finishResolve(undefined);
            });
            queue.push({
                cleanup: job.cleanup,
                code,
                grammar,
                reject: job.reject,
                resolve: job.resolve,
                signal,
            });
            void drain();
            return job.promise;
        },
    };
}

/**
 * Runs one queued direct job and settles it. The abort checks around the dynamic import
 * and the grammar load keep a cancelled block from tokenizing code it no longer shows.
 */
async function runDirectJob(job: DirectHighlightJob): Promise<void> {
    if (job.signal?.aborted) {
        job.cleanup();
        job.resolve(undefined);
        return;
    }

    try {
        const engine = await import("./engine");
        if (job.signal?.aborted) {
            job.cleanup();
            job.resolve(undefined);
            return;
        }
        const prepared = await engine.prepareHighlightGrammar(job.grammar.id);
        if (job.signal?.aborted || prepared === undefined) {
            job.cleanup();
            job.resolve(undefined);
            return;
        }
        const tokens = engine.tokenizePreparedGrammar(job.code, prepared);
        job.cleanup();
        job.resolve(job.signal?.aborted ? undefined : tokens);
    } catch (error: unknown) {
        job.cleanup();
        if (job.signal?.aborted) {
            job.resolve(undefined);
        } else {
            job.reject(error);
        }
    }
}

let defaultExecutor: HighlightExecutor | undefined;
let testExecutorOverride: HighlightExecutor | undefined;

/**
 * Tokenizes `code` for the light and dark themes at once.
 *
 * Returns undefined when the grammar is unknown or the request is aborted before it starts.
 * The worker runs off the render path; workerless environments and worker failures use the
 * direct engine instead.
 */
export async function highlight(code: string, language: string, options?: HighlightOptions): Promise<HighlightResult> {
    if (options?.signal?.aborted) {
        return undefined;
    }
    const grammar = resolveLanguage(language);
    if (grammar === undefined) {
        return undefined;
    }
    return getHighlightExecutor().execute(code, grammar, options?.signal);
}

/** Overrides the active {@link HighlightExecutor} inside unit tests. Pass undefined to restore defaults. */
export function setHighlightExecutorForTests(executor: HighlightExecutor | undefined): void {
    testExecutorOverride = executor;
}

function getHighlightExecutor(): HighlightExecutor {
    if (testExecutorOverride !== undefined) {
        return testExecutorOverride;
    }
    if (defaultExecutor !== undefined) {
        return defaultExecutor;
    }
    if (typeof Worker !== "undefined") {
        defaultExecutor = createWorkerHighlightExecutor(
            () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
        );
    } else {
        defaultExecutor = createDirectHighlightExecutor();
    }
    return defaultExecutor;
}
