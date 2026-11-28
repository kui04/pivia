import { type CatalogSnapshot, isRecord, parseCatalogSnapshot } from "@pivia/protocol";

import type { ObjectStoreDefinition, StoreRecord } from "@/lib/indexeddb";

/** One persisted catalog row; the fixed key keeps a single record. */
export interface CatalogRecord {
    readonly key: string;
    readonly value: CatalogSnapshot;
}

/** Object stores owned by the catalog cache. */
export type CatalogStores = {
    readonly workspace_catalog: StoreRecord<CatalogRecord, string>;
};

/** Store name used by the catalog cache. */
export const CATALOG_STORE = "workspace_catalog" as const satisfies keyof CatalogStores;

/** Fixed key of the single workspace catalog record. */
export const CATALOG_RECORD_KEY = "default";

/** Runtime store definition merged into the app cache schema. */
export const CATALOG_STORE_DEFINITIONS = {
    [CATALOG_STORE]: { keyPath: "key" },
} as const satisfies { [K in keyof CatalogStores]: ObjectStoreDefinition };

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
