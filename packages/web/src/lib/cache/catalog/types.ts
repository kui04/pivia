import type { CatalogSnapshot } from "@pivia/protocol";

/** Persistence for the workspace session catalog. */
export interface WorkspaceCatalogCache {
    get(): Promise<CatalogSnapshot | null>;
    put(snapshot: CatalogSnapshot): Promise<void>;
}
