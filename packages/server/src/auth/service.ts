import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** Default session lifetime: seven days. */
export const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Default failed login budget per client inside {@link DEFAULT_RATE_WINDOW_MS}. */
export const DEFAULT_MAX_FAILURES = 10;

/** Default window over which failed logins are counted: one minute. */
export const DEFAULT_RATE_WINDOW_MS = 60 * 1000;

/** Sessions kept alive at once; a new session evicts the oldest so unclosed tabs cannot grow RAM. */
export const MAX_ACTIVE_SESSIONS = 256;

/** Client failure buckets kept at once, bounding memory against rotated client keys. */
export const MAX_FAILURE_BUCKETS = 1024;

/** Smallest accepted session lifetime, so a cookie always outlives the request that set it. */
const MIN_SESSION_TTL_MS = 1000;

/**
 * Either an explicit password or a deliberate opt-out.
 *
 * A discriminant keeps the illegal `disabled` plus `password` pair unrepresentable, which a
 * `disabled?: boolean` flag would allow.
 */
export type AuthServiceOptions = (
    | {
          /**
           * Plaintext startup password.
           *
           * Only its SHA-256 digest stays in memory: the password is 24 random bytes from
           * {@link generatePassword}, so an offline brute force is infeasible and a slow KDF would
           * only add latency. A user-chosen password must switch this to scrypt or argon2.
           */
          readonly kind: "password";
          readonly password: string;
      }
    | {
          /** Explicit opt-out; every request counts as authenticated. */
          readonly kind: "disabled";
      }
) &
    AuthTimingOptions;

/** Timing and rate-limit tuning shared by both auth modes. */
export interface AuthTimingOptions {
    /** Failed logins allowed per client inside `rateWindowMs`; defaults to 10. */
    readonly maxFailures?: number | undefined;
    /** Clock override for deterministic tests; defaults to `Date.now`. */
    readonly nowMs?: (() => number) | undefined;
    /** Window over which failed logins are counted; defaults to one minute. */
    readonly rateWindowMs?: number | undefined;
    /** Session lifetime; defaults to seven days. */
    readonly sessionTtlMs?: number | undefined;
}

/** Outcome of one login attempt. */
export type LoginResult =
    | { readonly kind: "accepted"; readonly token: string }
    | { readonly kind: "invalid-credentials" }
    | { readonly kind: "rate-limited"; readonly retryAfterSeconds: number };

/** Attempt budget decision taken before a password is verified. */
type AttemptReservation = { readonly limited: false } | { readonly limited: true; readonly retryAfterSeconds: number };

/** Failed attempts for one client inside the current window. */
interface FailureBucket {
    count: number;
    windowStartMs: number;
}

/**
 * Password verification, per-client failure limiting, and opaque session tokens.
 *
 * The class knows nothing about HTTP: the caller reads the cookie and passes the raw value. That
 * keeps the security rules testable without Fastify, and keeps the transport free of auth logic.
 */
export class AuthService {
    /** True when requests must present a valid session token. */
    get required(): boolean {
        return this.passwordDigest !== null;
    }
    /** Session lifetime handed to the session cookie. */
    get sessionTtlMs(): number {
        return this.sessionTtlMsValue;
    }
    private readonly failures = new Map<string, FailureBucket>();
    private readonly maxFailures: number;
    private readonly nowMs: () => number;
    private readonly passwordDigest: Buffer | null;
    private readonly rateWindowMs: number;

    private readonly sessionTtlMsValue: number;

    private readonly tokens = new Map<string, number>();

    /** @throws RangeError when a timing option is out of range. */
    constructor(options: AuthServiceOptions) {
        this.passwordDigest = options.kind === "password" ? parsePassword(options.password) : null;
        if (options.kind === "password" && this.passwordDigest === null) {
            throw new RangeError("Auth password must not be empty.");
        }

        this.sessionTtlMsValue = readNumber(
            options.sessionTtlMs,
            DEFAULT_SESSION_TTL_MS,
            MIN_SESSION_TTL_MS,
            "sessionTtlMs",
        );
        this.rateWindowMs = readNumber(options.rateWindowMs, DEFAULT_RATE_WINDOW_MS, 1, "rateWindowMs");

        const maxFailures = options.maxFailures ?? DEFAULT_MAX_FAILURES;
        if (!Number.isSafeInteger(maxFailures) || maxFailures < 1) {
            throw new RangeError("maxFailures must be a positive integer.");
        }
        this.maxFailures = maxFailures;
        this.nowMs = options.nowMs ?? (() => Date.now());
    }

    /** True when `token` names a session that is still valid. */
    isSessionValid(token: string | undefined): boolean {
        if (this.passwordDigest === null) {
            return true;
        }
        if (token === undefined || token.length === 0) {
            return false;
        }
        const expiresAt = this.tokens.get(token);
        if (expiresAt === undefined) {
            return false;
        }
        if (expiresAt <= this.nowMs()) {
            this.tokens.delete(token);
            return false;
        }
        return true;
    }

    /**
     * Verify a password for `clientKey` and issue a session token on success.
     *
     * A rejected attempt spends one slot of the client's budget before the password is checked, so
     * concurrent attempts cannot race past the limit; a successful attempt clears the budget.
     */
    login(password: string, clientKey: string): LoginResult {
        if (this.passwordDigest === null) {
            return { kind: "accepted", token: this.issueToken() };
        }

        const reservation = this.reserveAttempt(clientKey);
        if (reservation.limited) {
            return { kind: "rate-limited", retryAfterSeconds: reservation.retryAfterSeconds };
        }

        if (!matchesDigest(this.passwordDigest, password)) {
            return { kind: "invalid-credentials" };
        }

        this.failures.delete(clientKey);
        return { kind: "accepted", token: this.issueToken() };
    }

    /** Revoke an issued session token; unknown or expired tokens are ignored. */
    logout(token: string | undefined): void {
        if (token === undefined || token.length === 0) {
            return;
        }
        this.tokens.delete(token);
    }

    /** Issue a fresh opaque token, dropping expired ones and evicting the oldest above the cap. */
    private issueToken(): string {
        const now = this.nowMs();
        for (const [token, expiresAt] of this.tokens) {
            if (expiresAt <= now) {
                this.tokens.delete(token);
            }
        }
        while (this.tokens.size >= MAX_ACTIVE_SESSIONS) {
            const oldestToken = this.tokens.keys().next().value;
            if (oldestToken === undefined) {
                break;
            }
            this.tokens.delete(oldestToken);
        }

        // 32 random bytes cannot be guessed by a client or correlated with a previous session.
        const token = randomBytes(32).toString("base64url");
        this.tokens.set(token, now + this.sessionTtlMsValue);
        return token;
    }

    /** Spend one slot of `clientKey`'s failure budget, or report how long the client must wait. */
    private reserveAttempt(clientKey: string): AttemptReservation {
        const now = this.nowMs();
        const existing = this.failures.get(clientKey);

        if (existing !== undefined) {
            const elapsedMs = now - existing.windowStartMs;
            if (elapsedMs < this.rateWindowMs) {
                if (existing.count >= this.maxFailures) {
                    return {
                        limited: true,
                        retryAfterSeconds: Math.max(1, Math.ceil((this.rateWindowMs - elapsedMs) / 1000)),
                    };
                }
                existing.count += 1;
                return { limited: false };
            }
            // The window ended, so the previous failures no longer count against this client.
            this.failures.delete(clientKey);
        }

        this.sweepFailures(now);
        this.failures.set(clientKey, { count: 1, windowStartMs: now });
        return { limited: false };
    }

    /** Drop expired buckets and, when the cap is reached, the oldest ones. */
    private sweepFailures(now: number): void {
        if (this.failures.size < MAX_FAILURE_BUCKETS) {
            return;
        }
        for (const [key, bucket] of this.failures) {
            if (now - bucket.windowStartMs >= this.rateWindowMs) {
                this.failures.delete(key);
            }
        }
        while (this.failures.size >= MAX_FAILURE_BUCKETS) {
            const oldestKey = this.failures.keys().next().value;
            if (oldestKey === undefined) {
                return;
            }
            this.failures.delete(oldestKey);
        }
    }
}

/** Generate a URL-safe high-entropy startup password. */
export function generatePassword(): string {
    return randomBytes(24).toString("base64url");
}

/** SHA-256 digest of a password. Comparing digests keeps `timingSafeEqual` on fixed-length buffers. */
function digestPassword(password: string): Buffer {
    return createHash("sha256").update(password, "utf8").digest();
}

/** Compare a candidate password against a stored digest without leaking content by timing. */
function matchesDigest(digest: Buffer, candidate: string): boolean {
    const candidateDigest = parsePassword(candidate);
    return candidateDigest !== null && timingSafeEqual(candidateDigest, digest);
}

/** Return a fresh SHA-256 digest of `password`, or `null` when the password is empty. */
function parsePassword(password: string): Buffer | null {
    return password.length === 0 ? null : digestPassword(password);
}

/** Read a finite number above `minimum`, or throw. */
function readNumber(value: number | undefined, fallback: number, minimum: number, name: string): number {
    const resolved = value ?? fallback;
    if (!Number.isFinite(resolved) || resolved < minimum) {
        throw new RangeError(`${name} must be a finite number of at least ${minimum}.`);
    }
    return resolved;
}
