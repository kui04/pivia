import { prepareHighlightGrammar, tokenizePreparedGrammar } from "./engine";
import { type HighlightJob, type HighlightWorkerResponse, parseHighlightWorkerRequest } from "./protocol";

type WorkerJob = { cancelled: boolean } & HighlightJob;

const pendingJobs: WorkerJob[] = [];
let activeJob: undefined | WorkerJob;
let draining = false;

async function drainQueue(): Promise<void> {
    if (draining) {
        return;
    }
    draining = true;
    try {
        while (pendingJobs.length > 0) {
            const next = pendingJobs.shift();
            if (next === undefined) {
                continue;
            }
            activeJob = next;
            try {
                await processJob(next);
            } finally {
                if (activeJob === next) {
                    activeJob = undefined;
                }
            }
            if (pendingJobs.length > 0) {
                // Yield between queued jobs so incoming cancel messages dequeue before tokenization.
                await new Promise<void>((resolve) => {
                    setTimeout(resolve, 0);
                });
            }
        }
    } finally {
        draining = false;
        if (pendingJobs.length > 0) {
            void drainQueue();
        }
    }
}

function isCancelled(job: WorkerJob): boolean {
    // The message handler mutates the flag while this job awaits; a helper keeps the read out
    // of the control-flow narrowing that a direct property read would get after the first check.
    return job.cancelled;
}

function postResponse(response: HighlightWorkerResponse): void {
    // DedicatedWorkerGlobalScope.postMessage accepts one argument; globalThis stays DOM-lib compatible.
    self.postMessage(response);
}

async function processJob(job: WorkerJob): Promise<void> {
    if (isCancelled(job)) {
        postResponse({ id: job.id, kind: "cancelled" });
        return;
    }

    try {
        const prepared = await prepareHighlightGrammar(job.grammarId);
        if (isCancelled(job)) {
            postResponse({ id: job.id, kind: "cancelled" });
            return;
        }
        if (prepared === undefined) {
            postResponse({ id: job.id, kind: "result", tokens: [] });
            return;
        }

        const tokens = tokenizePreparedGrammar(job.code, prepared);
        if (isCancelled(job)) {
            postResponse({ id: job.id, kind: "cancelled" });
            return;
        }
        postResponse({ id: job.id, kind: "result", tokens });
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        postResponse({ id: job.id, kind: "error", message });
    }
}

self.addEventListener("message", (event: MessageEvent<unknown>) => {
    const request = parseHighlightWorkerRequest(event.data);
    if (request === undefined) {
        return;
    }

    switch (request.kind) {
        case "cancel": {
            const queuedIndex = pendingJobs.findIndex((job) => job.id === request.id);
            if (queuedIndex !== -1) {
                pendingJobs.splice(queuedIndex, 1);
                postResponse({ id: request.id, kind: "cancelled" });
                return;
            }
            // Only the active job can be cancelled while running; finished ids are not tracked.
            if (activeJob?.id === request.id) {
                activeJob.cancelled = true;
            }
            return;
        }
        case "highlight":
            pendingJobs.push({ cancelled: false, code: request.code, grammarId: request.grammarId, id: request.id });
            void drainQueue();
            return;
    }
});
