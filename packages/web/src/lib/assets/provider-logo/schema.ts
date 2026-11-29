import type { DBSchema, StoreNames } from "idb";

import { isFiniteNumber, isRecord } from "@pivia/protocol";

import type { DatabaseDefinition } from "@/lib/indexeddb";

declare const ProviderIdBrand: unique symbol;

/** Branded provider slug validated for `https://models.dev/logos/{provider}.svg`. */
export type ProviderId = { readonly [ProviderIdBrand]: "ProviderId" } & string;

/** Persisted provider logo row, keyed by provider. */
export type ProviderLogoRow =
    | {
          readonly expiresAtMs: number;
          readonly kind: "missing";
          readonly provider: ProviderId;
      }
    | {
          readonly expiresAtMs: number;
          readonly kind: "svg";
          readonly provider: ProviderId;
          readonly svg: string;
      };

/** Object stores owned by the provider logo asset database. */
export interface ProviderLogoStores extends DBSchema {
    readonly provider_logo: {
        readonly key: ProviderId;
        readonly value: ProviderLogoRow;
    };
}

/** Store name used by the provider logo cache. */
export const PROVIDER_LOGO_STORE = "provider_logo" as const satisfies StoreNames<ProviderLogoStores>;

/** Database name, version, and store layout for public provider assets. */
export const PROVIDER_LOGO_SCHEMA: DatabaseDefinition<ProviderLogoStores> = {
    name: "pivia.assets.v1",
    upgrade(database) {
        if (!database.objectStoreNames.contains(PROVIDER_LOGO_STORE)) {
            database.createObjectStore(PROVIDER_LOGO_STORE, { keyPath: "provider" });
        }
    },
    version: 1,
};

const PROVIDER_SLUG_RE = /^[A-Za-z0-9._-]+$/;

/**
 * Parses a provider slug from the model catalog.
 *
 * Rejects empty strings, `.`, any string containing `..`, and anything outside `[A-Za-z0-9._-]`,
 * so a provider slug cannot escape the logo path.
 */
export function parseProviderId(raw: string): null | ProviderId {
    if (raw.length === 0 || raw === "." || raw.includes("..") || !PROVIDER_SLUG_RE.test(raw)) {
        return null;
    }
    return raw as ProviderId;
}

/** Parses one untrusted provider logo row from IndexedDB. */
export function parseProviderLogoRow(raw: unknown): null | ProviderLogoRow {
    if (!isRecord(raw) || typeof raw.provider !== "string" || !isFiniteNumber(raw.expiresAtMs)) {
        return null;
    }
    const provider = parseProviderId(raw.provider);
    if (provider === null) {
        return null;
    }
    if (raw.kind === "missing") {
        return { expiresAtMs: raw.expiresAtMs, kind: "missing", provider };
    }
    if (raw.kind === "svg" && typeof raw.svg === "string" && raw.svg.includes("<svg")) {
        return { expiresAtMs: raw.expiresAtMs, kind: "svg", provider, svg: raw.svg };
    }
    return null;
}
