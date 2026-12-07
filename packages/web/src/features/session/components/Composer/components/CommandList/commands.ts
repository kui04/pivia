import { Fuzzy } from "@/shared/utils";

import type { SessionImageContent } from "../../../../store";
import type { ComposerSubmission, LocalSlashCommandName, SlashCommandRow } from "../../types";

/** Definition of one local slash command executable through `@pivia/protocol`. */
export interface LocalSlashCommandSpec {
    readonly argHint?: string | undefined;
    readonly description: string;
    readonly name: LocalSlashCommandName;
}

/** Built-in local slash commands mapped directly to session commands. */
export const LOCAL_SLASH_COMMANDS: readonly LocalSlashCommandSpec[] = [
    { argHint: "[instructions]", description: "Compact conversation context", name: "compact" },
    { argHint: "<name>", description: "Set session display name", name: "name" },
    { description: "Clear queued steering and follow-up messages", name: "clear-queue" },
];

const LOCAL_COMMAND_NAMES: Readonly<Record<string, LocalSlashCommandName>> = {
    "clear-queue": "clear-queue",
    compact: "compact",
    name: "name",
};

const BLOCKED_HINTS: Readonly<Record<string, string>> = {
    model: "Choose the model from the picker at the bottom of the composer.",
    resume: "Switch sessions from the workspace sidebar.",
    session: "Manage sessions from the sidebar or top bar.",
    thinking: "Choose the thinking level from the picker at the bottom of the composer.",
};

const SKILL_PREFIX = "skill:";

/** Filter and rank slash command autocomplete rows for the active query token. */
export function commandRows(
    query: string,
    remoteCommands: readonly SlashCommandRow[] = [],
): readonly SlashCommandRow[] {
    const localRows: SlashCommandRow[] = LOCAL_SLASH_COMMANDS.map((spec) => ({
        description: spec.description,
        id: `local-${spec.name}`,
        name: spec.name,
        ...(spec.argHint === undefined ? {} : { argHint: spec.argHint }),
    }));
    const rows = [...localRows, ...remoteCommands];

    const bare = Fuzzy.filter(rows, query, (row) => bareCommandName(row.name));
    const found = new Set(bare.map((row) => row.id));
    const full = Fuzzy.filter(
        rows.filter((row) => row.name.startsWith(SKILL_PREFIX) && !found.has(row.id)),
        query,
        (row) => row.name,
    );
    return [...bare, ...full];
}

/**
 * Parse composer text and staged images into a {@link ComposerSubmission}.
 *
 * Unknown or CLI-only slash commands (`/model`, `/thinking`, `/foo`) return `blocked_command`
 * instead of reaching the LLM as plain text.
 */
export function parseComposerSubmission(
    text: string,
    images: readonly SessionImageContent[],
    behavior: "followUp" | "prompt" | "steer",
    remoteCommandNames: readonly string[] = [],
): ComposerSubmission {
    const trimmed = text.trim();
    if (trimmed.length === 0 && images.length === 0) {
        return { kind: "empty" };
    }

    const name = slashName(trimmed);
    if (name !== null) {
        if (name.length === 0) {
            return {
                hint: "Type a command after the slash.",
                kind: "blocked_command",
                name: "",
            };
        }

        const localCommand = LOCAL_COMMAND_NAMES[name];
        if (localCommand !== undefined && Object.hasOwn(LOCAL_COMMAND_NAMES, name)) {
            const args = trimmed.slice(1 + name.length).trim();
            return {
                args,
                command: localCommand,
                kind: "local_command",
            };
        }

        if (remoteCommandNames.includes(name)) {
            return {
                behavior,
                images,
                kind: "prompt",
                message: trimmed,
            };
        }

        return {
            hint: BLOCKED_HINTS[name] ?? `/${name} is not an available command.`,
            kind: "blocked_command",
            name,
        };
    }

    return {
        behavior,
        images,
        kind: "prompt",
        message: trimmed,
    };
}

/** Extract the leading slash command token (without `/`), or `null` when not starting with `/`. */
export function slashName(text: string): null | string {
    const trimmed = text.trimStart();
    if (!trimmed.startsWith("/")) {
        return null;
    }
    return trimmed.slice(1).split(/\s+/, 1)[0] ?? "";
}

function bareCommandName(name: string): string {
    return name.startsWith(SKILL_PREFIX) ? name.slice(SKILL_PREFIX.length) : name;
}
