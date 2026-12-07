import { IconButton, Image, ImageViewer, ScrollArea, Tabular } from "@components";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { type ReactElement, useCallback, useEffect, useRef, useState } from "react";

import { useImageViewer } from "@/shared/hooks";
import { cn, Formatter, normalizeWheelDelta, prefersReducedMotion } from "@/shared/utils";

import type { AttachmentId, StagedImageAttachment } from "../../types";

import styles from "./AttachmentStrip.module.css";

/** Props of {@link AttachmentStrip}. */
export interface AttachmentStripProps {
    /** Optional class name merged onto the outer strip container. */
    readonly className?: string | undefined;
    /** Staged image attachments rendered in horizontal order. */
    readonly items: readonly StagedImageAttachment[];
    /** Invoked when the user removes a staged image tile. */
    readonly onRemove: (id: AttachmentId) => void;
}

const SCROLL_STEP_PX = 200;
const WHEEL_LINE_PX = 16;

/**
 * Horizontal scrolling strip of compact staged image thumbnails with wheel-to-horizontal
 * translation, hidden scrollbars, and modal inspection via {@link ImageViewer}.
 */
export function AttachmentStrip({ className, items, onRemove }: AttachmentStripProps): null | ReactElement {
    const viewportRef = useRef<HTMLDivElement | null>(null);
    const [edges, setEdges] = useState({ left: false, right: false });
    const viewer = useImageViewer<AttachmentId>();

    const measureEdges = useCallback(() => {
        const element = viewportRef.current;
        if (element === null) {
            return;
        }
        const overflow = element.scrollWidth - element.clientWidth;
        setEdges({
            left: element.scrollLeft > 1,
            right: overflow > 1 && element.scrollLeft < overflow - 1,
        });
    }, []);

    useEffect(() => {
        const element = viewportRef.current;
        if (element === null) {
            return;
        }
        const handleWheel = (event: WheelEvent): void => {
            if (element.scrollWidth <= element.clientWidth) {
                return;
            }
            // Let horizontal trackpad/Shift+Wheel gestures use the browser's native horizontal scroll.
            if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) {
                return;
            }
            const delta = normalizeWheelDelta(event.deltaY, event.deltaMode, element.clientWidth, WHEEL_LINE_PX);
            if (delta === 0) {
                return;
            }
            event.preventDefault();
            element.scrollLeft += delta;
        };

        element.addEventListener("scroll", measureEdges, { passive: true });
        // Register non-passive wheel listener so vertical wheel events translate sideways without page scroll.
        element.addEventListener("wheel", handleWheel, { passive: false });

        const frame = requestAnimationFrame(measureEdges);

        if (typeof ResizeObserver === "undefined") {
            return () => {
                cancelAnimationFrame(frame);
                element.removeEventListener("scroll", measureEdges);
                element.removeEventListener("wheel", handleWheel);
            };
        }
        const observer = new ResizeObserver(measureEdges);
        observer.observe(element);
        return () => {
            cancelAnimationFrame(frame);
            element.removeEventListener("scroll", measureEdges);
            element.removeEventListener("wheel", handleWheel);
            observer.disconnect();
        };
    }, [items.length, measureEdges]);

    const selectedItem =
        viewer.selection === undefined ? undefined : items.find((item) => item.id === viewer.selection);

    if (items.length === 0) {
        return null;
    }

    const nudge = (direction: -1 | 1): void => {
        const reducedMotion = prefersReducedMotion();
        viewportRef.current?.scrollBy({
            behavior: reducedMotion ? "auto" : "smooth",
            left: direction * SCROLL_STEP_PX,
        });
    };

    return (
        <>
            <div className={cn(styles.strip, className)}>
                <ScrollArea
                    className={styles.scroll}
                    label="Staged attachments"
                    viewportRef={viewportRef}
                    viewportTabIndex={-1}
                >
                    <ul aria-label="Attachments" className={styles.list}>
                        {items.map((item) => {
                            const sizeLabel = Formatter.byteSize(item.byteLength);
                            return (
                                <li className={styles.card} key={item.id}>
                                    <Image
                                        alt={item.name}
                                        className={styles.imageTrigger}
                                        imgClassName={styles.thumb}
                                        onOpen={() => {
                                            viewer.show(item.id);
                                        }}
                                        openLabel={`Inspect ${item.name}`}
                                        src={`data:${item.image.mimeType};base64,${item.image.data}`}
                                        title={`${item.name} · ${sizeLabel}`}
                                    />
                                    <div className={styles.meta}>
                                        <span className={styles.name} title={item.name}>
                                            {item.name}
                                        </span>
                                        <Tabular className={styles.subtitle}>{sizeLabel}</Tabular>
                                    </div>
                                    <IconButton
                                        className={styles.removeButton}
                                        label={`Remove ${item.name}`}
                                        onClick={() => {
                                            onRemove(item.id);
                                        }}
                                        radius="full"
                                        size="sm"
                                        type="button"
                                    >
                                        <X />
                                    </IconButton>
                                </li>
                            );
                        })}
                    </ul>
                </ScrollArea>
                {edges.left ? (
                    <div className={styles.edge} data-side="left">
                        <IconButton
                            className={styles.nudgeButton}
                            label="Scroll attachments left"
                            onClick={() => {
                                nudge(-1);
                            }}
                            radius="full"
                            size="sm"
                            type="button"
                        >
                            <ChevronLeft />
                        </IconButton>
                    </div>
                ) : null}
                {edges.right ? (
                    <div className={styles.edge} data-side="right">
                        <IconButton
                            className={styles.nudgeButton}
                            label="Scroll attachments right"
                            onClick={() => {
                                nudge(1);
                            }}
                            radius="full"
                            size="sm"
                            type="button"
                        >
                            <ChevronRight />
                        </IconButton>
                    </div>
                ) : null}
            </div>

            {viewer.selection !== undefined && selectedItem !== undefined ? (
                <ImageViewer
                    alt={selectedItem.name}
                    caption={`${selectedItem.name} · ${Formatter.byteSize(selectedItem.byteLength)}`}
                    onOpenChange={viewer.onOpenChange}
                    open={viewer.open}
                    src={`data:${selectedItem.image.mimeType};base64,${selectedItem.image.data}`}
                />
            ) : null}
        </>
    );
}
