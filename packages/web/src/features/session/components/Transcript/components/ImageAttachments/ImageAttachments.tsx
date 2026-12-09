import type { ReactElement } from "react";

import { Image, ImageViewer } from "@components";

import { useImageViewer } from "@/shared/hooks";
import { cn } from "@/shared/utils";

import type { SessionImageContent } from "../../../../model";

import styles from "./ImageAttachments.module.css";

/** Props of {@link ImageAttachments}. */
export interface ImageAttachmentsProps {
    readonly className?: string | undefined;
    readonly idPrefix: string;
    readonly images: readonly SessionImageContent[];
    readonly label: string;
}

/** Thumbnail strip opening each attached image inside the shared {@link ImageViewer}. */
export function ImageAttachments({ className, idPrefix, images, label }: ImageAttachmentsProps): null | ReactElement {
    const viewer = useImageViewer<number>();
    const selectedImage = viewer.selection === undefined ? undefined : images[viewer.selection];

    if (images.length === 0) {
        return null;
    }

    return (
        <>
            <div className={cn(styles.images, className)}>
                {images.map((image, index) => {
                    const name = `${label} ${index + 1}`;
                    return (
                        <Image
                            alt={name}
                            className={styles.imageTrigger}
                            imgClassName={styles.image}
                            key={`${idPrefix}-image-${index}`}
                            onOpen={() => {
                                viewer.show(index);
                            }}
                            openLabel={`Inspect ${name}`}
                            src={`data:${image.mimeType};base64,${image.data}`}
                        />
                    );
                })}
            </div>

            {viewer.selection !== undefined && selectedImage !== undefined ? (
                <ImageViewer
                    alt={`${label} ${viewer.selection + 1}`}
                    onOpenChange={viewer.onOpenChange}
                    open={viewer.open}
                    src={`data:${selectedImage.mimeType};base64,${selectedImage.data}`}
                />
            ) : null}
        </>
    );
}
