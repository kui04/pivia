import type { DBSchema, StoreNames } from "idb";

import { type CatalogSnapshot, isRecord, parseCatalogSnapshot } from "@pivia/protocol";

/** One persisted catalog row; the fixed key keeps a single record. */
export interface CatalogRecord {
    readonly key: string;
    readonly value: CatalogSnapshot;
}

/** Object stores owned by the catalog cache. */
export interface CatalogStores extends DBSchema {
    readonly workspace_catalog: {
        readonly key: string;
        readonly value: CatalogRecord;
    };
}

/** Store name used by the catalog cache. */
export const CATALOG_STORE = "workspace_catalog" as const satisfies StoreNames<CatalogStores>;

/** Fixed key of the single workspace catalog record. */
export const CATALOG_RECORD_KEY = "default";

/**
 * Parses one untrusted `workspace_catalog` row.
 *
 * Validates the single-record wrapper (`key` must equal the caller's fixed key) and its catalog
 * payload, and returns the wrapper so the caller never rebuilds it.
 */
export function parseCatalogRecord(raw: unknown, key: string): CatalogRecord | null {
    if (!isRecord(raw) || raw.key !== key) {
        return null;
    }
    const value = parseCatalogSnapshot(raw.value);
    return value === null ? null : { key, value };
}
