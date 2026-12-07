import type { TObject, TProperties, TSchema, TString } from "typebox";

/** One HTTP endpoint: method, path, auth visibility, and JSON schema. */
export interface HttpEndpoint<TPattern extends string = string> {
    readonly method: HttpMethod;
    readonly path: TPattern;
    /** True when the endpoint is reachable without authentication, such as health and login. */
    readonly public: boolean;
    readonly schema: HttpRouteSchema<TPattern>;
}

/** HTTP methods used by API endpoint descriptors. */
export type HttpMethod = "DELETE" | "GET" | "PATCH" | "POST" | "PUT";

/**
 * JSON schema of one HTTP route.
 *
 * Request schemas reject unknown properties, so a typo fails the request instead of being dropped.
 */
export interface HttpRouteSchema<TPattern extends string> {
    readonly body?: TSchema | undefined;
    readonly params?: PathParamSchema<TPattern> | undefined;
    readonly querystring?: TObject | undefined;
    readonly response: Readonly<Record<number, TSchema>>;
}

/**
 * Names of the `:name` segments in a route pattern.
 *
 * `"/api/sessions/:id/close"` yields `"id"`.
 */
export type PathParamName<TPattern extends string> = TPattern extends `${string}/:${infer TName}/${infer TRest}`
    ? PathParamName<`/${TRest}`> | TName
    : TPattern extends `${string}/:${infer TName}`
      ? TName
      : never;

/** Required string values for every `:name` segment of a route pattern. */
export type PathParams<TPattern extends string> = {
    readonly [TName in PathParamName<TPattern>]: string;
};

/**
 * Parameter schema of a route pattern.
 *
 * The mapped shape rejects a descriptor whose `params` schema does not declare every `:name` of its
 * own path.
 */
export type PathParamSchema<TPattern extends string> = [PathParamName<TPattern>] extends [never]
    ? TObject<TProperties>
    : TObject<{ readonly [TName in PathParamName<TPattern>]: TString }>;

/**
 * Build a concrete URL from a route pattern, its path parameters, and optional query parameters.
 *
 * Shared by HTTP routes and WebSocket upgrade requests.
 *
 * @throws Error when a `:name` segment of the pattern has no matching parameter.
 */
export function buildEndpointUrl<TPattern extends string>(
    endpoint: { readonly path: TPattern },
    params: PathParams<TPattern>,
    query?: URLSearchParams,
): string {
    const values = params as Readonly<Record<string, string | undefined>>;
    const pathname = endpoint.path.replace(/:([A-Za-z0-9_]+)/g, (_match, name: string) => {
        const value = values[name];
        if (value === undefined) {
            throw new Error(`Missing path parameter "${name}" for ${endpoint.path}.`);
        }
        return encodeURIComponent(value);
    });
    const search = query?.toString() ?? "";
    return search === "" ? pathname : `${pathname}?${search}`;
}

/**
 * Type-check a route descriptor and keep its literal type, which is what lets Fastify infer handler
 * types and the web client check path parameters at the call site.
 */
export function defineHttpEndpoint<const TPattern extends string, const TEndpoint extends HttpEndpoint<TPattern>>(
    endpoint: { readonly path: TPattern } & TEndpoint,
): TEndpoint {
    return endpoint;
}
