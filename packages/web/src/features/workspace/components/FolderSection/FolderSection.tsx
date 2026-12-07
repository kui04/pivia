import type { SessionId } from "@pivia/protocol";

import {
    Collapsible,
    CollapsiblePanel,
    CollapsibleTrigger,
    Icon,
    IconButton,
    LoadingIndicator,
    VisuallyHidden,
} from "@components";
import { FolderClosed, FolderOpen, Plus } from "lucide-react";
import { type ReactElement } from "react";

import { useMediaQuery } from "@/shared/hooks";

import type { SidebarFolderSection } from "../../store";

import { SessionRow, type SessionRowActions } from "../SessionRow";
import styles from "./FolderSection.module.css";

/** Props for {@link FolderSection}. */
export interface FolderSectionProps {
    readonly attachedIds?: ReadonlySet<SessionId> | undefined;
    readonly canSplitColumn?: boolean | undefined;
    readonly canSplitRow?: boolean | undefined;
    /** False when search filtering expands all groups automatically. */
    readonly collapsible?: boolean | undefined;
    /** Disables the folder create button without replacing it with a spinner. */
    readonly createDisabled?: boolean | undefined;
    /** True while a session is being created directly in this folder. */
    readonly creating?: boolean | undefined;
    readonly folder: SidebarFolderSection;
    readonly headingLevel?: 2 | 3 | undefined;
    readonly hoverless?: boolean | undefined;
    readonly needsInputIds?: ReadonlySet<SessionId> | undefined;
    readonly nowMs: number;
    readonly onNewSession?: ((cwd: string) => void) | undefined;
    readonly onToggle: () => void;
    readonly rowActions: SessionRowActions;
}

/**
 * Collapsible working directory section grouping unpinned {@link SessionRow} items under a sticky
 * folder header with a direct new-session trigger.
 */
export function FolderSection({
    attachedIds,
    canSplitColumn,
    canSplitRow,
    collapsible = true,
    createDisabled = false,
    creating = false,
    folder,
    headingLevel = 2,
    hoverless: hoverlessProp,
    needsInputIds,
    nowMs,
    onNewSession,
    onToggle,
    rowActions,
}: FolderSectionProps): ReactElement {
    const queriedHoverless = useMediaQuery("(hover: none)");
    const hoverless = hoverlessProp ?? queriedHoverless;
    const Heading = headingLevel === 2 ? "h2" : "h3";
    const canCreate = onNewSession !== undefined && folder.cwd !== "";

    return (
        <Collapsible
            className={styles.section}
            disabled={!collapsible}
            onOpenChange={() => {
                onToggle();
            }}
            open={!folder.collapsed}
            render={<section />}
        >
            <div className={styles.headingRow} data-creating={creating}>
                <Heading className={styles.heading}>
                    <CollapsibleTrigger className={styles.toggle} title={folder.cwd || undefined}>
                        <Icon className={styles.folder}>{folder.collapsed ? <FolderClosed /> : <FolderOpen />}</Icon>
                        <span className={styles.label}>{folder.label}</span>
                        {folder.cwd === "" ? null : <VisuallyHidden>, {folder.cwd}</VisuallyHidden>}
                    </CollapsibleTrigger>
                </Heading>
                {canCreate ? (
                    <span className={styles.createAction}>
                        {creating ? (
                            <LoadingIndicator kind="working" label={`Creating session in ${folder.label}`} size={16} />
                        ) : (
                            <IconButton
                                className={styles.createButton}
                                disabled={createDisabled}
                                label={`New session in ${folder.label}`}
                                onClick={() => {
                                    onNewSession(folder.cwd);
                                }}
                                type="button"
                            >
                                <Plus />
                            </IconButton>
                        )}
                    </span>
                ) : null}
            </div>
            <CollapsiblePanel>
                <ul className={styles.list}>
                    {folder.sessions.map((session) => (
                        <SessionRow
                            actions={rowActions}
                            canSplitColumn={canSplitColumn}
                            canSplitRow={canSplitRow}
                            hoverless={hoverless}
                            key={session.id}
                            locallyAttached={attachedIds?.has(session.id) ?? false}
                            needsInput={needsInputIds?.has(session.id) ?? false}
                            nowMs={nowMs}
                            session={session}
                        />
                    ))}
                </ul>
            </CollapsiblePanel>
        </Collapsible>
    );
}
