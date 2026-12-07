import { describe, expect, it } from "vitest";

import { formatAttachmentError, readImageFiles } from "./attachments";

describe("readImageFiles", () => {
    it("reads supported image files into base64 attachments and rejects unsupported or oversized inputs", async () => {
        const png = new File([new Uint8Array([137, 80, 78, 71])], "diagram.png", { type: "image/png" });
        const extOnly = new File([new Uint8Array([1, 2, 3])], "clip.webp");
        const badType = new File(["plain"], "notes.txt", { type: "text/plain" });
        const huge = new File([new Uint8Array(64)], "large.png", { type: "image/png" });

        const result = await readImageFiles([png, extOnly, badType, huge], 32);

        expect(result.attachments).toHaveLength(2);
        expect(result.attachments[0]).toMatchObject({
            byteLength: 4,
            image: { mimeType: "image/png", type: "image" },
            name: "diagram.png",
        });
        expect(result.attachments[1]?.image.mimeType).toBe("image/webp");

        expect(result.errors.map(formatAttachmentError)).toEqual([
            "notes.txt is not a supported image (text/plain).",
            "large.png exceeds the 32B image limit.",
        ]);
    });
});
