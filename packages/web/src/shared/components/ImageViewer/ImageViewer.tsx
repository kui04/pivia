import { Dialog } from "@base-ui/react/dialog";
import { ImageOff, Minus, Plus, RotateCcw, X } from "lucide-react";
import { useRef, useState } from "react";
import { TransformComponent, TransformWrapper, useControls, useTransformComponent } from "react-zoom-pan-pinch";

import { cn } from "@/shared/utils";

import { Icon } from "../Icon";
import { IconButton } from "../IconButton";
import visuallyHidden from "../VisuallyHidden/VisuallyHidden.module.css";
import styles from "./ImageViewer.module.css";

export type ImageViewerProps = {
    alt: string;
    caption?: string | undefined;
    /** Applies to the dialog popup. */
    className?: string | undefined;
    onOpenChange: (open: boolean) => void;
    open: boolean;
    src: string;
};

type LoadStatus = "error" | "loaded" | "loading";

/**
 * A controlled single-image viewer. Base UI Dialog owns modal focus, scroll
 * lock, Escape and focus return; react-zoom-pan-pinch owns wheel, pinch, drag
 * and double-click zoom. The caller supplies the trigger and the open state.
 *
 * Zoom actions are immediate. The dialog is the only timed transition, so the
 * viewer does not carry a second motion scale with its own durations.
 */
export function ImageViewer({ alt, caption, className, onOpenChange, open, src }: ImageViewerProps) {
    const popupRef = useRef<HTMLDivElement>(null);
    const [loadedSrc, setLoadedSrc] = useState<null | string>(null);
    const [failedSrc, setFailedSrc] = useState<null | string>(null);
    const status: LoadStatus = failedSrc === src ? "error" : loadedSrc === src ? "loaded" : "loading";

    const description = caption !== undefined && caption !== "" ? caption : alt !== "" ? alt : "Image viewer";

    return (
        <Dialog.Root
            onOpenChange={onOpenChange}
            onOpenChangeComplete={(nextOpen) => {
                if (!nextOpen) {
                    setFailedSrc(null);
                }
            }}
            open={open}
        >
            <Dialog.Portal>
                <Dialog.Backdrop className={styles.backdrop} data-slot="image-viewer-backdrop" />
                <Dialog.Popup
                    className={cn(styles.popup, className)}
                    data-slot="image-viewer"
                    initialFocus={popupRef}
                    ref={popupRef}
                    tabIndex={-1}
                >
                    <Dialog.Title className={visuallyHidden.root}>Image viewer</Dialog.Title>
                    <Dialog.Description className={visuallyHidden.root}>{description}</Dialog.Description>

                    <div className={styles.topbar}>
                        <div className={styles.closeSurface}>
                            <Dialog.Close
                                render={
                                    <IconButton label="Close" radius="full">
                                        <X />
                                    </IconButton>
                                }
                            />
                        </div>
                    </div>

                    <div className={styles.stage} data-slot="image-viewer-stage">
                        {status === "error" ? (
                            <div className={styles.error} data-slot="image-viewer-error" role="alert">
                                <Icon size="lg">
                                    <ImageOff />
                                </Icon>
                                <span>Image could not be loaded.</span>
                            </div>
                        ) : (
                            <TransformWrapper
                                autoAlignment={{ disabled: true }}
                                doubleClick={{ animationTime: 0, mode: "toggle", step: 1 }}
                                keyboard={{ animationTime: 0, disabled: false, panStep: 32, zoomStep: 0.15 }}
                                limitToBounds
                                maxScale={5}
                                minScale={1}
                                panning={{ velocityDisabled: true }}
                                smooth={false}
                                velocityAnimation={{ disabled: true }}
                                wheel={{ step: 0.15 }}
                                zoomAnimation={{ disabled: true }}
                            >
                                <TransformComponent
                                    contentClass={styles.content ?? ""}
                                    contentStyle={{ height: "100%", width: "100%" }}
                                    wrapperClass={styles.canvas ?? ""}
                                    wrapperProps={{
                                        "aria-label": "Image canvas. Use arrow keys to pan and plus or minus to zoom.",
                                        role: "region",
                                    }}
                                    wrapperStyle={{ height: "100%", width: "100%" }}
                                >
                                    <img
                                        alt={alt}
                                        className={styles.image}
                                        data-slot="image-viewer-image"
                                        data-status={status}
                                        draggable={false}
                                        key={src}
                                        onError={() => {
                                            setLoadedSrc(null);
                                            setFailedSrc(src);
                                        }}
                                        onLoad={() => {
                                            setFailedSrc(null);
                                            setLoadedSrc(src);
                                        }}
                                        src={src}
                                    />
                                </TransformComponent>

                                {status === "loading" ? (
                                    <div className={styles.status} data-slot="image-viewer-loading">
                                        Loading image...
                                    </div>
                                ) : null}

                                {status === "loaded" ? <ViewerFooter caption={caption} /> : null}
                            </TransformWrapper>
                        )}
                    </div>
                </Dialog.Popup>
            </Dialog.Portal>
        </Dialog.Root>
    );
}

function ViewerFooter({ caption }: { caption: string | undefined }) {
    const scale = useTransformComponent(({ state }) => state.scale);
    const { resetTransform, zoomIn, zoomOut } = useControls();

    return (
        <div className={styles.footer} data-slot="image-viewer-footer">
            {caption === undefined || caption === "" ? null : (
                <p className={styles.caption} data-slot="image-viewer-caption">
                    {caption}
                </p>
            )}
            <div className={styles.toolbar} data-slot="image-viewer-toolbar">
                <span aria-live="polite" className={styles.zoom} data-slot="image-viewer-zoom" role="status">
                    {Math.round(scale * 100)}%
                </span>
                <IconButton
                    label="Zoom out"
                    onClick={() => {
                        void zoomOut();
                    }}
                    radius="full"
                >
                    <Minus />
                </IconButton>
                <IconButton
                    label="Zoom in"
                    onClick={() => {
                        void zoomIn();
                    }}
                    radius="full"
                >
                    <Plus />
                </IconButton>
                <IconButton
                    label="Reset zoom"
                    onClick={() => {
                        void resetTransform(0);
                    }}
                    radius="full"
                >
                    <RotateCcw />
                </IconButton>
            </div>
        </div>
    );
}
