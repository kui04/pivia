import { sessionBranchEndpoint } from "./branch.ts";
import { sessionTranscriptEndpoint } from "./transcript.ts";

export * from "./branch.ts";
export * from "./commands.ts";
export * from "./config.ts";
export * from "./ids.ts";
export * from "./requests.ts";
export * from "./state.ts";
export * from "./stream.ts";
export * from "./transcript.ts";
export * from "./ui.ts";

/**
 * Session HTTP endpoints.
 *
 * Creating a session is not an HTTP request: it would leave the session unowned until a client
 * attaches, so `session:create` on `/ws` both creates and attaches. Direct commands and UI answers
 * for attached sessions also run on `/ws`, while large transcripts stay on HTTP to prevent
 * head-of-line blocking on the shared socket.
 */
export const sessionHttpEndpoints = {
    sessionBranch: sessionBranchEndpoint,
    sessionTranscript: sessionTranscriptEndpoint,
};
