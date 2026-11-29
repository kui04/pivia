import type { RpcExtensionUIRequest } from "@earendil-works/pi-coding-agent";

import { type Static, Type } from "typebox";

/** One extension status line set through `ctx.ui.setStatus`. */
export const SessionUiStatusSchema = Type.Object(
    {
        key: Type.String(),
        text: Type.String(),
    },
    { additionalProperties: false },
);

/** One extension status line set through `ctx.ui.setStatus`. */
export type SessionUiStatus = Static<typeof SessionUiStatusSchema>;

/** One extension widget set through `ctx.ui.setWidget`; lines render verbatim. */
export const SessionUiWidgetSchema = Type.Object(
    {
        key: Type.String(),
        lines: Type.Array(Type.String()),
        /** The SDK defaults to `aboveEditor` when the extension names no placement. */
        placement: Type.Union([Type.Literal("aboveEditor"), Type.Literal("belowEditor")]),
    },
    { additionalProperties: false },
);

/** One extension widget set through `ctx.ui.setWidget`; lines render verbatim. */
export type SessionUiWidget = Static<typeof SessionUiWidgetSchema>;

/** Extension-owned chrome that stays with the session across reconnects. */
export const SessionUiStateSchema = Type.Object(
    {
        statuses: Type.Array(SessionUiStatusSchema),
        /** Window title set through `ctx.ui.setTitle`, or `null` when the extension set none. */
        title: Type.Union([Type.String(), Type.Null()]),
        widgets: Type.Array(SessionUiWidgetSchema),
    },
    { additionalProperties: false },
);

/** Extension-owned chrome that stays with the session across reconnects. */
export type SessionUiState = Static<typeof SessionUiStateSchema>;

/** One extension UI request, carried verbatim from the Pi SDK RPC protocol. */
export const SessionUiRequestSchema = Type.Unsafe<RpcExtensionUIRequest>({});

/**
 * Extension dialog that stays pending until a client answers it.
 *
 * `notify`, `setStatus`, `setWidget`, `setTitle`, and `set_editor_text` are one-way and never
 * appear here.
 */
export type SessionUiDialogRequest = Extract<
    RpcExtensionUIRequest,
    { method: "confirm" | "editor" | "input" | "select" }
>;

/**
 * Wire schema of one pending extension dialog.
 *
 * The schema is unconstrained so the SDK RPC type stays the single definition of each dialog.
 */
export const SessionUiDialogRequestSchema = Type.Unsafe<SessionUiDialogRequest>({});
