import { Clipboard, Formatter } from "@/shared/utils";

import type { AttachmentId, AttachmentReadError, AttachmentReadResult, StagedImageAttachment } from "../../types";

/** Maximum single-image byte size accepted by the composer boundary (10 MiB). */
export const MAX_IMAGE_ATTACHMENT_BYTES = 10 * 1024 * 1024;

const SUPPORTED_IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
    avif: "image/avif",
    gif: "image/gif",
    jpeg: "image/jpeg",
    jpg: "image/jpeg",
    png: "image/png",
    svg: "image/svg+xml",
    webp: "image/webp",
};

let nextAttachmentCounter = 0;

/** Construct a branded {@link AttachmentId} for a newly staged attachment. */
export function createAttachmentId(): AttachmentId {
    nextAttachmentCounter += 1;
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return crypto.randomUUID() as AttachmentId;
    }
    return `attachment-${nextAttachmentCounter}` as AttachmentId;
}

/** Format a user-facing message for one {@link AttachmentReadError}. */
export function formatAttachmentError(error: AttachmentReadError): string {
    switch (error.kind) {
        case "read_failed":
            return `Cannot read ${error.name}: ${error.message}`;
        case "too_large":
            return `${error.name} exceeds the ${Formatter.byteSize(error.maxBytes)} image limit.`;
        case "unsupported_type":
            return `${error.name} is not a supported image (${error.mimeType}).`;
    }
}

/** Extract and validate pasted image files from a clipboard `DataTransfer`. */
export async function readClipboardImages(
    transfer: DataTransfer | null,
    maxBytes: number = MAX_IMAGE_ATTACHMENT_BYTES,
): Promise<AttachmentReadResult> {
    const files = await Clipboard.readFiles(transfer);
    if (files.length === 0) {
        return { attachments: [], errors: [] };
    }
    return readImageFiles(files, maxBytes);
}

/** Read and validate browser `File` objects into base64-backed {@link StagedImageAttachment} items. */
export async function readImageFiles(
    files: Iterable<File>,
    maxBytes: number = MAX_IMAGE_ATTACHMENT_BYTES,
): Promise<AttachmentReadResult> {
    const attachments: StagedImageAttachment[] = [];
    const errors: AttachmentReadError[] = [];

    for (const file of files) {
        const name = file.name.length > 0 ? file.name : "Pasted image";
        const mimeType = inferImageMimeType(file);
        if (mimeType === null) {
            errors.push({
                kind: "unsupported_type",
                mimeType: file.type.length > 0 ? file.type : "unknown",
                name,
            });
            continue;
        }
        if (file.size > maxBytes) {
            errors.push({
                byteLength: file.size,
                kind: "too_large",
                maxBytes,
                name,
            });
            continue;
        }
        try {
            const data = await Clipboard.blobToBase64(file);
            attachments.push({
                byteLength: file.size,
                id: createAttachmentId(),
                image: {
                    data,
                    mimeType,
                    type: "image",
                },
                name,
            });
        } catch (cause) {
            errors.push({
                kind: "read_failed",
                message: cause instanceof Error ? cause.message : String(cause),
                name,
            });
        }
    }

    return { attachments, errors };
}

function inferImageMimeType(file: File): null | string {
    if (file.type.startsWith("image/")) {
        return file.type;
    }
    const dot = file.name.lastIndexOf(".");
    if (dot === -1) {
        return null;
    }
    const ext = file.name.slice(dot + 1).toLowerCase();
    return SUPPORTED_IMAGE_EXTENSIONS[ext] ?? null;
}
