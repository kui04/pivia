import type { UserMessage } from "@earendil-works/pi-ai";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import type { SessionBranchRequest, SessionBranchResponse, SessionId } from "@pivia/protocol";

/** Options for {@link branchSession}. */
export interface SessionBranchOptions {
    readonly id: SessionId;
    /** Open an isolated `SessionManager` for `id`, or `null` when no file holds it. */
    readonly openFile: (id: SessionId) => null | SessionManager;
    /** Record where the newly created branch file lives before any catalog scan sees it. */
    readonly rememberFile: (id: SessionId, path: string) => Promise<void>;
    readonly request: SessionBranchRequest;
}

/** Result of one branch request, in the terms the route answers with. */
export type SessionBranchOutcome =
    | { readonly kind: "created"; readonly response: SessionBranchResponse }
    | { readonly kind: "empty" }
    | { readonly kind: "invalid"; readonly message: string }
    | { readonly kind: "not-found" };

/**
 * Write a new session file that holds one path of an existing session.
 *
 * The source is read through a manager of its own, never through a live runtime:
 * `createBranchedSession` moves the manager it is called on to the new file and would steal the
 * running session. A run that is still streaming is copied as far as it has written, which is what
 * Pi's own fork does.
 *
 * Fork and clone are this one operation with a different target, so the request names a position. A
 * branch must hold a conversation: Pi writes a session file with the first user message, so a
 * branch that ends before it would produce an id no client could open.
 */
export async function branchSession(options: SessionBranchOptions): Promise<SessionBranchOutcome> {
    const { id, openFile, rememberFile, request } = options;
    const manager = openFile(id);
    if (manager === null) {
        return { kind: "not-found" };
    }

    const selectedId = request.entryId ?? manager.getLeafId();
    if (selectedId === null) {
        return { kind: "empty" };
    }

    let selectedText: null | string = null;
    let targetId: null | string;
    if (request.entryId === undefined || request.position === "at") {
        // A request without an entry duplicates the active branch at the leaf the server reads now;
        // a client's copy of the leaf can lag a background run, so it never sends one.
        if (manager.getEntry(selectedId) === undefined) {
            return { kind: "invalid", message: "The session has no such entry." };
        }
        targetId = selectedId;
    } else {
        const entry = manager.getEntry(selectedId);
        if (entry === undefined) {
            return { kind: "invalid", message: "The session has no such entry." };
        }
        if (entry.type !== "message" || entry.message.role !== "user") {
            return { kind: "invalid", message: "A branch before an entry needs a user message." };
        }
        // The branch ends before the message, so the client can put its text back in the editor.
        targetId = entry.parentId;
        selectedText = userMessageText(entry.message.content);
    }
    if (targetId === null || !holdsConversation(manager, targetId)) {
        return { kind: "empty" };
    }

    const path = manager.createBranchedSession(targetId);
    if (path === undefined) {
        throw new Error(`The session manager did not persist the branch of ${id}.`);
    }
    const sessionId = manager.getSessionId();
    // The client opens this session right after the answer, so its location must resolve now;
    // the catalog's next scan builds the row itself.
    await rememberFile(sessionId, path);
    return { kind: "created", response: { selectedText, sessionId } };
}

/** True when the path ending at `leafId` holds a user or assistant message, which is what makes Pi write a file. */
function holdsConversation(manager: SessionManager, leafId: string): boolean {
    return manager
        .getBranch(leafId)
        .some(
            (entry) =>
                entry.type === "message" && (entry.message.role === "user" || entry.message.role === "assistant"),
        );
}

/** Text Pi reports for a user message; image blocks carry none. */
function userMessageText(content: UserMessage["content"]): string {
    if (typeof content === "string") {
        return content;
    }
    return content.map((part) => (part.type === "text" ? part.text : "")).join("");
}
