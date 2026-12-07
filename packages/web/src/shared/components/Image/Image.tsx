import type { ComponentProps } from "react";

import { cn } from "@/shared/utils";

import styles from "./Image.module.css";

export type ImageProps = {
    alt: string;
    /** Styles the trigger when `onOpen` is set; otherwise styles the image. */
    className?: string | undefined;
    /** Styles the image itself, so a caller can keep its own image CSS. */
    imgClassName?: string | undefined;
    /** Opens the caller-owned viewer. Without it, the image is not interactive. */
    onOpen?: (() => void) | undefined;
    /** Accessible name for the trigger. Defaults to a name built from `alt`. */
    openLabel?: string | undefined;
    src: string;
} & NativeImageProps;

type NativeImageProps = Omit<ComponentProps<"img">, "alt" | "className" | "src">;

/**
 * A display image. Supplying `onOpen` turns it into a dialog trigger; the caller
 * owns the ImageViewer and its open state. `className` styles the trigger,
 * while `imgClassName` styles the image, so a caller can keep its own image
 * rules.
 */
export function Image({
    alt,
    className,
    decoding = "async",
    imgClassName,
    loading = "lazy",
    onOpen,
    openLabel,
    src,
    ...props
}: ImageProps) {
    const image = (
        <img
            alt={alt}
            className={cn(styles.image, onOpen === undefined ? className : undefined, imgClassName)}
            data-slot="image"
            decoding={decoding}
            loading={loading}
            src={src}
            {...props}
        />
    );

    if (onOpen === undefined) {
        return image;
    }

    const label =
        openLabel === undefined || openLabel === "" ? (alt === "" ? "View image" : `View image: ${alt}`) : openLabel;

    return (
        <button
            aria-haspopup="dialog"
            aria-label={label}
            className={cn(styles.trigger, className)}
            data-slot="image-trigger"
            onClick={onOpen}
            type="button"
        >
            {image}
        </button>
    );
}
