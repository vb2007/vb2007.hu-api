import type { DocsModule } from "../openapi";
import {
    duration,
    errorResponse,
    failedAttemptsWindow,
    limitedResponse,
    objectId,
    redirectResponse,
    requestTooLarge,
    serverError,
    sessionForbiddenResponse
} from "../components";
import { Responses } from "../../constants/responses";
import {
    OAUTH_CLIENT_CHECKS_PER_IP,
    ACCOUNT_STATUS_REQUESTS_PER_CLIENT,
    ACCOUNT_STATUS_REQUESTS_WINDOW_MS,
    OAUTH_STATUS_ENTRIES_MAX,
    OAUTH_INACTIVE_INTROSPECTIONS_PER_CLIENT,
    OAUTH_CODE_SECONDS,
    OAUTH_ACCESS_TOKEN_SECONDS,
    FAILED_ATTEMPTS_PER_IP,
    OAUTH_PARAM_MAX_LENGTH,
    OAUTH_AUTHORIZATIONS_PER_ACCOUNT,
    OAUTH_AUTHORIZATIONS_WINDOW_MS,
    FAILED_TOKEN_EXCHANGES_PER_CLIENT,
    OAUTH_TOKEN_FORM_MAX_BYTES
} from "../../constants/limits";

export const tags: DocsModule["tags"] = [
    {
        name: "OAuth",
        description:
            "Sign in with vb2007.hu for the site's first-party apps (OAuth 2.0 authorization code flow with PKCE), and server-to-server routes for them. Each app is a client registered by the site's owner, and its server authenticates with its client id and secret as `Authorization: Basic base64(client_id:client_secret)`."
    }
];

const accountEntry = (key: "email" | "sub", description: string) => ({
    type: "object",
    required: [key, "exists"],
    properties: {
        [key]: { type: "string", description },
        exists: { type: "boolean" },
        id: { ...objectId, description: "The account's id: its `sub`. Only when it exists." },
        username: { type: "string", description: "Only when it exists." },
        isSuperuser: { type: "boolean", description: "Only when it exists." },
        suspendedAt: {
            type: ["string", "null"],
            format: "date-time",
            description:
                "When the account was suspended, `null` when it isn't. Only when it exists."
        }
    }
});

const stringList = (description: string) => ({
    type: "array",
    maxItems: OAUTH_STATUS_ENTRIES_MAX,
    items: { type: "string" },
    description
});

const authorizeFields: Record<string, { description: string; [field: string]: unknown }> = {
    response_type: { type: "string", enum: ["code"], description: "Always `code`." },
    client_id: { type: "string", description: "The client's id." },
    redirect_uri: {
        type: "string",
        format: "uri",
        description: "One of the client's registered redirect URIs, matched exactly."
    },
    state: {
        type: "string",
        minLength: 1,
        maxLength: OAUTH_PARAM_MAX_LENGTH,
        description: "The client's opaque value, sent back unchanged with the code or error."
    },
    code_challenge: {
        type: "string",
        pattern: "^[A-Za-z0-9_-]{43}$",
        description:
            "The PKCE challenge (RFC 7636): the unpadded base64url SHA-256 of the client's `code_verifier`, 43 characters."
    },
    code_challenge_method: {
        type: "string",
        enum: ["S256"],
        description: "Always `S256`: `plain` is refused."
    },
    nonce: {
        type: "string",
        minLength: 1,
        maxLength: OAUTH_PARAM_MAX_LENGTH,
        description:
            "The client's value for this login, answered with the identity by `POST /oauth/token`."
    }
};

const authorizeExample = {
    response_type: "code",
    client_id: "spotdl",
    redirect_uri: "https://spotdl.vb2007.hu/login/callback",
    state: "af0ifjsldkj",
    code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    code_challenge_method: "S256",
    nonce: "n-0S6_WzA2Mj"
};

const identityFields = ["sub", "email", "email_verified", "username", "isSuperuser"];

const identityProperties = {
    sub: { ...objectId, description: "The account's id." },
    email: { type: "string", format: "email" },
    email_verified: {
        type: "boolean",
        description: "Whether the address was verified (by a mailed code or GitHub)."
    },
    username: { type: "string" },
    isSuperuser: { type: "boolean" }
};

const identityExample = {
    sub: "6745a1f2c3d4e5f601234567",
    email: "user@example.com",
    email_verified: true,
    username: "someone",
    isSuperuser: false
};

const tokenError = (
    description: string,
    ...errors: { error: string; error_description?: string }[]
) => ({
    description,
    headers: {
        "Cache-Control": {
            description: "`no-store`, except on invalid JSON.",
            schema: { type: "string" }
        }
    },
    content: {
        "application/json": {
            schema: {
                type: "object",
                required: ["error"],
                properties: {
                    error: { type: "string" },
                    error_description: { type: "string", description: "With every OAuth error." }
                }
            },
            examples: Object.fromEntries(
                errors.map((value, index: number) => [
                    `error${index + 1}`,
                    { summary: value.error_description ?? value.error, value }
                ])
            )
        }
    }
});

const tokenFields = {
    type: "object",
    required: ["grant_type", "code", "redirect_uri", "code_verifier"],
    properties: {
        grant_type: { type: "string", enum: ["authorization_code"] },
        code: { type: "string", description: "The code from the client's redirect URI." },
        redirect_uri: {
            type: "string",
            format: "uri",
            description: "The same `redirect_uri` the authorization request sent."
        },
        code_verifier: {
            type: "string",
            pattern: "^[A-Za-z0-9._~-]{43,128}$",
            description: "The PKCE verifier the `code_challenge` was made from."
        }
    }
};

const tokenExample = {
    grant_type: "authorization_code",
    code: "SplxlOBeZQQYbYS6WxSbIA-Hk2nVx8mgaAtVwvzX2dE",
    redirect_uri: "https://spotdl.vb2007.hu/login/callback",
    code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
};

export const paths: DocsModule["paths"] = {
    "/oauth/accounts/status": {
        post: {
            tags: ["OAuth"],
            summary: "Check accounts' status",
            description: `Answers the current state of up to ${OAUTH_STATUS_ENTRIES_MAX} accounts, looked up by e-mail address or by \`sub\` (the account id), so an app can end its sessions of suspended or deleted accounts and keep usernames current. It answers one entry per requested item: the \`emails\` first, then the \`subs\`, each in the order sent, duplicates included. An entry only tells whether the account exists and, if so, its \`id\`, \`username\`, \`isSuperuser\` and \`suspendedAt\`.

Needs the credentials of a client registered with \`accountStatus: true\`, never a session or API key. Rejected credentials count ${OAUTH_CLIENT_CHECKS_PER_IP} per client IP in ${failedAttemptsWindow}, after which that IP's wrong credentials answer \`429\` while valid ones still work, so nobody can lock a client out by knowing its id, and each client can make ${ACCOUNT_STATUS_REQUESTS_PER_CLIENT} requests in ${duration(ACCOUNT_STATUS_REQUESTS_WINDOW_MS)}, whatever their answer.`,
            security: [{ clientAuth: [] }],
            requestBody: {
                required: true,
                content: {
                    "application/json": {
                        schema: {
                            type: "object",
                            properties: {
                                emails: stringList(
                                    "E-mail addresses, matched trimmed and lowercase like logins are. One that isn't an account's answers `exists: false`."
                                ),
                                subs: stringList(
                                    "Account ids, matched ignoring case: the entry echoes the `sub` as sent, while `id` is always lowercase, so store `id`. One that isn't a 24 character hex id, or no account's, answers `exists: false`."
                                )
                            },
                            description: `At least one of \`emails\` and \`subs\`, with 1 to ${OAUTH_STATUS_ENTRIES_MAX} entries in all.`
                        },
                        example: {
                            emails: ["user@example.com", "gone@example.com"],
                            subs: ["6745a1f2c3d4e5f601234567"]
                        }
                    }
                }
            },
            responses: {
                "200": {
                    description: "One entry per requested item.",
                    content: {
                        "application/json": {
                            schema: {
                                type: "object",
                                required: ["accounts"],
                                properties: {
                                    accounts: {
                                        type: "array",
                                        items: {
                                            oneOf: [
                                                accountEntry("email", "The address as sent."),
                                                accountEntry("sub", "The id as sent.")
                                            ]
                                        }
                                    }
                                }
                            },
                            example: {
                                accounts: [
                                    {
                                        email: "user@example.com",
                                        exists: true,
                                        id: "6745a1f2c3d4e5f601234567",
                                        username: "someone",
                                        isSuperuser: false,
                                        suspendedAt: null
                                    },
                                    { email: "gone@example.com", exists: false },
                                    {
                                        sub: "6745a1f2c3d4e5f601234567",
                                        exists: true,
                                        id: "6745a1f2c3d4e5f601234567",
                                        username: "someone",
                                        isSuperuser: false,
                                        suspendedAt: null
                                    }
                                ]
                            }
                        }
                    }
                },
                "400": errorResponse(
                    `Invalid JSON, a body that isn't an object, \`emails\` or \`subs\` that isn't a list of strings, or fewer than 1 or more than ${OAUTH_STATUS_ENTRIES_MAX} entries in all.`,
                    Responses.invalidJson,
                    Responses.OAuth.invalidStatusRequest
                ),
                "401": { $ref: "#/components/responses/InvalidClient" },
                "403": errorResponse(
                    "The client isn't registered with `accountStatus: true`.",
                    Responses.OAuth.accountStatusNotAllowed
                ),
                "413": requestTooLarge,
                "429": limitedResponse(
                    `Wrong credentials after ${OAUTH_CLIENT_CHECKS_PER_IP} rejected client credentials from this IP address in ${failedAttemptsWindow}, or any request after ${ACCOUNT_STATUS_REQUESTS_PER_CLIENT} requests from this client in ${duration(ACCOUNT_STATUS_REQUESTS_WINDOW_MS)}.`,
                    Responses.tooManyFailedAttempts,
                    Responses.OAuth.tooManyRequests
                ),
                "500": serverError
            }
        }
    },
    "/oauth/introspect": {
        post: {
            tags: ["OAuth"],
            summary: "Check an API key",
            description: `Tells the app whether a vb2007.hu API key (\`vbk_…\`) its user gave it is live and holds one of the app's scopes, like RFC 7662 token introspection. App scopes are \`<client>:<scope>\` for the client's registered scopes (e.g. \`spotdl:submit\`), chosen by the user when creating the key. They allow no route of this API.

A key is \`active\` only when it exists, hasn't expired, its account isn't suspended, and it holds at least one of the calling client's app scopes. Anything else, a token that isn't shaped like a key included, answers \`{ "active": false }\` and nothing more. \`scopes\` lists only the calling client's app scopes the key holds, not its other scopes. An active answer updates the key's \`lastUsedAt\`, at most once a minute like on any key use; an inactive one never does, so a client can't touch keys it can't use. The route's own answers carry \`Cache-Control: no-store\` (the shared invalid JSON \`400\` and \`413\` don't). Apps may cache an answer for about a minute, so a revoked key stops working within that time.

Needs a client's credentials, never a session or API key. Rejected credentials count ${OAUTH_CLIENT_CHECKS_PER_IP} per client IP in ${failedAttemptsWindow}, after which that IP's wrong credentials answer \`429\` while valid ones still work. Inactive checks of tokens shaped like a key count ${OAUTH_INACTIVE_INTROSPECTIONS_PER_CLIENT} per client in ${failedAttemptsWindow}: inactive checks over the limit answer \`429\` until the window ends; active ones are never limited. Tokens not shaped like a key and \`400\`s aren't counted. An app should check the token's shape first and cache inactive answers too, so junk keys don't use up its budget.`,
            security: [{ clientAuth: [] }],
            requestBody: {
                required: true,
                content: {
                    "application/json": {
                        schema: {
                            type: "object",
                            required: ["token"],
                            properties: {
                                token: { type: "string", description: "The API key to check." }
                            }
                        },
                        example: { token: `vbk_${"0".repeat(39)}x9Qk` }
                    }
                }
            },
            responses: {
                "200": {
                    description:
                        "Whether the key is active for this client, with its account and the client's scopes it holds when it is.",
                    content: {
                        "application/json": {
                            schema: {
                                oneOf: [
                                    {
                                        type: "object",
                                        required: [
                                            "active",
                                            "sub",
                                            "email",
                                            "username",
                                            "scopes",
                                            "expiresAt"
                                        ],
                                        properties: {
                                            active: { type: "boolean", const: true },
                                            sub: {
                                                ...objectId,
                                                description: "The key's account id."
                                            },
                                            email: { type: "string", format: "email" },
                                            username: { type: "string" },
                                            scopes: {
                                                type: "array",
                                                minItems: 1,
                                                items: { type: "string" },
                                                description:
                                                    "The calling client's app scopes the key holds, as `<client>:<scope>`."
                                            },
                                            expiresAt: {
                                                type: ["string", "null"],
                                                format: "date-time",
                                                description:
                                                    "When the key expires, `null` when it never does."
                                            }
                                        }
                                    },
                                    {
                                        type: "object",
                                        required: ["active"],
                                        properties: { active: { type: "boolean", const: false } },
                                        additionalProperties: false
                                    }
                                ]
                            },
                            examples: {
                                active: {
                                    value: {
                                        active: true,
                                        sub: "6745a1f2c3d4e5f601234567",
                                        email: "user@example.com",
                                        username: "someone",
                                        scopes: ["spotdl:submit"],
                                        expiresAt: "2027-02-19T10:00:00.000Z"
                                    }
                                },
                                inactive: { value: { active: false } }
                            }
                        }
                    }
                },
                "400": errorResponse(
                    "Invalid JSON, or no `token` string in the body.",
                    Responses.invalidJson,
                    Responses.OAuth.missingToken
                ),
                "401": { $ref: "#/components/responses/InvalidClient" },
                "413": requestTooLarge,
                "429": limitedResponse(
                    `Wrong credentials after ${OAUTH_CLIENT_CHECKS_PER_IP} rejected client credentials from this IP address in ${failedAttemptsWindow}, or an inactive check after ${OAUTH_INACTIVE_INTROSPECTIONS_PER_CLIENT} inactive checks by this client in ${failedAttemptsWindow}. Active checks are never limited.`,
                    Responses.tooManyFailedAttempts,
                    Responses.OAuth.tooManyInactiveTokens
                ),
                "500": serverError
            }
        }
    },
    "/oauth/clients/{clientId}": {
        get: {
            tags: ["OAuth"],
            summary: "Get a client",
            description:
                "Answers a registered client's id, display name and app scopes, for the site's authorize page to show which app asks to sign in and for the API key form to offer the app's scopes. Public.",
            security: [],
            parameters: [
                {
                    name: "clientId",
                    in: "path",
                    required: true,
                    description: "The client's id.",
                    schema: { type: "string" }
                }
            ],
            responses: {
                "200": {
                    description: "The client.",
                    content: {
                        "application/json": {
                            schema: {
                                type: "object",
                                required: ["id", "name", "scopes"],
                                properties: {
                                    id: { type: "string" },
                                    name: { type: "string" },
                                    scopes: {
                                        type: "array",
                                        items: { type: "string" },
                                        description:
                                            "The client's app scopes as \`<client>:<scope>\`, which an API key can hold for \`POST /oauth/introspect\`. May be empty."
                                    }
                                }
                            },
                            example: { id: "spotdl", name: "spotdl-web", scopes: ["spotdl:submit"] }
                        }
                    }
                },
                "404": errorResponse("No client has this id.", Responses.OAuth.clientNotFound),
                "500": serverError
            }
        }
    },
    "/oauth/authorize": {
        get: {
            tags: ["OAuth"],
            summary: "Start a sign-in",
            description: `Where an app sends the browser to sign a user in (the OAuth 2.0 authorization endpoint, with PKCE). A valid request redirects to the site's authorize page with the same parameters (any others dropped), where the user logs in if needed and approves or denies with \`POST /oauth/authorize\`.

An unknown, missing or repeated \`client_id\`, or a \`redirect_uri\` that is missing, repeated or isn't exactly one of the client's, never redirects to the app: it goes to \`<site>/authorize?error=invalid_client\` or \`?error=invalid_redirect_uri\`. Any other problem redirects to the \`redirect_uri\` with \`error=unsupported_response_type\` (a \`response_type\` other than \`code\`) or \`error=invalid_request\` (any other parameter missing, repeated or invalid, \`plain\` PKCE included), plus the \`state\` when it is valid. Public.`,
            security: [],
            parameters: Object.entries(authorizeFields).map(
                ([name, { description, ...schema }]) => ({
                    name,
                    in: "query",
                    required: true,
                    description,
                    schema
                })
            ),
            responses: {
                "302": redirectResponse(
                    "To the site's authorize page, or back with an error.",
                    "`<site>/authorize?<the parameters>`, `<site>/authorize?error=<code>`, or `<redirect_uri>?error=<code>&state=<state>`.",
                    "https://vb2007.hu/authorize?response_type=code&client_id=spotdl&redirect_uri=https%3A%2F%2Fspotdl.vb2007.hu%2Flogin%2Fcallback&state=af0ifjsldkj&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256&nonce=n-0S6_WzA2Mj"
                ),
                "500": serverError
            }
        },
        post: {
            tags: ["OAuth"],
            summary: "Approve or deny a sign-in",
            description: `The site's authorize page sends the user's answer here, with the parameters \`GET /oauth/authorize\` handed it. Everything is checked again. Denying answers the \`redirect_uri\` with \`error=access_denied\` and the \`state\`. Approving issues a one-time code, valid for ${OAUTH_CODE_SECONDS} seconds and bound to the client, the \`redirect_uri\`, the \`code_challenge\`, the \`nonce\` and the account, and answers the \`redirect_uri\` with the \`code\` and \`state\` (added to any query it already has). The page then sends the browser there. The account's session is left as it is.

Needs a session, never an API key. Each account can make ${OAUTH_AUTHORIZATIONS_PER_ACCOUNT} requests in ${duration(OAUTH_AUTHORIZATIONS_WINDOW_MS)}, whatever their answer.`,
            security: [{ session: [] }],
            requestBody: {
                required: true,
                content: {
                    "application/json": {
                        schema: {
                            type: "object",
                            required: [...Object.keys(authorizeFields), "approve"],
                            properties: {
                                ...authorizeFields,
                                approve: {
                                    type: "boolean",
                                    description: "`true` to sign in to the app, `false` to deny."
                                }
                            }
                        },
                        example: { ...authorizeExample, approve: true }
                    }
                }
            },
            responses: {
                "200": {
                    description: "Where the page sends the browser. `Cache-Control: no-store`.",
                    headers: {
                        "Cache-Control": { description: "`no-store`.", schema: { type: "string" } }
                    },
                    content: {
                        "application/json": {
                            schema: {
                                type: "object",
                                required: ["redirectTo"],
                                properties: { redirectTo: { type: "string", format: "uri" } }
                            },
                            examples: {
                                approved: {
                                    value: {
                                        redirectTo:
                                            "https://spotdl.vb2007.hu/login/callback?code=SplxlOBeZQQYbYS6WxSbIA-Hk2nVx8mgaAtVwvzX2dE&state=af0ifjsldkj"
                                    }
                                },
                                denied: {
                                    value: {
                                        redirectTo:
                                            "https://spotdl.vb2007.hu/login/callback?error=access_denied&state=af0ifjsldkj"
                                    }
                                }
                            }
                        }
                    }
                },
                "400": errorResponse(
                    "Invalid JSON, an unknown `client_id`, a `redirect_uri` that isn't exactly one of the client's, or any other parameter missing or invalid (including `approve` that isn't a boolean).",
                    Responses.invalidJson,
                    Responses.OAuth.unknownClient,
                    Responses.OAuth.redirectUriNotAllowed,
                    Responses.OAuth.invalidAuthorizeRequest
                ),
                "403": sessionForbiddenResponse(),
                "413": requestTooLarge,
                "429": limitedResponse(
                    `After ${OAUTH_AUTHORIZATIONS_PER_ACCOUNT} requests from this account in ${duration(OAUTH_AUTHORIZATIONS_WINDOW_MS)}.`,
                    Responses.OAuth.tooManyAuthorizations
                ),
                "500": serverError
            }
        }
    },
    "/oauth/token": {
        post: {
            tags: ["OAuth"],
            summary: "Exchange a code for the identity",
            description: `The app's server trades the code from its redirect URI for the user's identity (the OAuth 2.0 token endpoint). The code works once: any exchange that sends it as a single \`code\` uses it up before anything else is checked, even one that fails. It must have been issued to this client in the last ${OAUTH_CODE_SECONDS} seconds, the \`redirect_uri\` must equal the authorization request's, the \`code_verifier\`'s SHA-256 must match the \`code_challenge\`, and the account must still exist and not be suspended. No session is created or changed, the user's own vb2007.hu session included.

Takes \`application/x-www-form-urlencoded\` as RFC 6749 asks, or JSON. Errors have the RFC 6749 §5.2 shape. Needs the client's credentials, never a session or API key. Rejected credentials count ${OAUTH_CLIENT_CHECKS_PER_IP} per client IP in ${failedAttemptsWindow}, after which that IP's wrong credentials answer \`429\`, and each client can fail ${FAILED_TOKEN_EXCHANGES_PER_CLIENT} exchanges (RFC 6749 error answers) in ${failedAttemptsWindow}: failures over the limit answer \`429\` instead of \`400\`, while valid exchanges are never limited.`,
            security: [{ clientAuth: [] }],
            requestBody: {
                required: true,
                content: {
                    "application/x-www-form-urlencoded": {
                        schema: tokenFields,
                        example: tokenExample
                    },
                    "application/json": { schema: tokenFields, example: tokenExample }
                }
            },
            responses: {
                "200": {
                    description:
                        "The account's identity and an access token for `GET /oauth/userinfo`. `Cache-Control: no-store`.",
                    headers: {
                        "Cache-Control": { description: "`no-store`.", schema: { type: "string" } }
                    },
                    content: {
                        "application/json": {
                            schema: {
                                type: "object",
                                required: [
                                    ...identityFields,
                                    "nonce",
                                    "access_token",
                                    "token_type",
                                    "expires_in"
                                ],
                                properties: {
                                    ...identityProperties,
                                    nonce: {
                                        type: "string",
                                        description: "The authorization request's `nonce`."
                                    },
                                    access_token: {
                                        type: "string",
                                        pattern: "^[A-Za-z0-9_-]{43}$",
                                        description: `A new access token for \`GET /oauth/userinfo\`, valid for ${OAUTH_ACCESS_TOKEN_SECONDS} seconds and usable any number of times until then. Only its SHA-256 is stored.`
                                    },
                                    token_type: { type: "string", const: "Bearer" },
                                    expires_in: {
                                        type: "integer",
                                        const: OAUTH_ACCESS_TOKEN_SECONDS,
                                        description: "The access token's lifetime in seconds."
                                    }
                                }
                            },
                            example: {
                                ...identityExample,
                                nonce: "n-0S6_WzA2Mj",
                                access_token: `${"0".repeat(39)}x9Qk`,
                                token_type: "Bearer",
                                expires_in: OAUTH_ACCESS_TOKEN_SECONDS
                            }
                        }
                    }
                },
                "400": tokenError(
                    "A failed exchange: `unsupported_grant_type` for a `grant_type` other than `authorization_code`, `invalid_request` for a missing or repeated parameter or a malformed `code_verifier`, `invalid_grant` for a code that is unknown, expired, used, another client's, or whose `redirect_uri`, `code_verifier` or account doesn't check out. Invalid JSON answers `{ error }` like elsewhere, and isn't counted as a failed exchange.",
                    {
                        error: "unsupported_grant_type",
                        error_description: Responses.OAuth.unsupportedGrantType
                    },
                    {
                        error: "invalid_request",
                        error_description: Responses.OAuth.invalidTokenRequest
                    },
                    {
                        error: "invalid_request",
                        error_description: Responses.OAuth.invalidCodeVerifier
                    },
                    { error: "invalid_grant", error_description: Responses.OAuth.invalidCode },
                    { error: "invalid_grant", error_description: Responses.OAuth.codeMismatch },
                    {
                        error: "invalid_grant",
                        error_description: Responses.OAuth.accountUnavailable
                    },
                    { error: Responses.invalidJson }
                ),
                "401": { $ref: "#/components/responses/InvalidClient" },
                "413": errorResponse(
                    `A JSON body over the usual limit, or a form over ${OAUTH_TOKEN_FORM_MAX_BYTES / 1024} KiB or with over 1000 fields.`,
                    Responses.requestTooLarge,
                    "too many parameters"
                ),
                "415": errorResponse(
                    "A form in a charset other than UTF-8.",
                    'unsupported charset "ISO-8859-1"'
                ),
                "429": limitedResponse(
                    `Wrong credentials after ${OAUTH_CLIENT_CHECKS_PER_IP} rejected client credentials from this IP address in ${failedAttemptsWindow}, or a failed exchange after ${FAILED_TOKEN_EXCHANGES_PER_CLIENT} failed exchanges by this client in ${failedAttemptsWindow}. A valid exchange is never limited.`,
                    Responses.tooManyFailedAttempts
                ),
                "500": serverError
            }
        }
    },
    "/oauth/userinfo": {
        get: {
            tags: ["OAuth"],
            summary: "Get an access token's identity",
            description: `Answers the identity of the account an access token from \`POST /oauth/token\` was issued for: the userinfo endpoint OAuth 2.0 clients read it from. The token goes in \`Authorization: Bearer <access_token>\` (RFC 6750), never a client's credentials, a session or an API key. It works any number of times for ${OAUTH_ACCESS_TOKEN_SECONDS} seconds after the exchange, while the account exists and isn't suspended; suspending the account (or lifting a suspension) deletes its tokens.

Rejected tokens (the \`invalid_token\` answers) count ${FAILED_ATTEMPTS_PER_IP} per client IP in ${failedAttemptsWindow}: rejected tokens over the limit answer \`429\` instead of \`401\`, while valid tokens are never limited.`,
            security: [{ accessToken: [] }],
            responses: {
                "200": {
                    description:
                        "The account's identity, read at the time of the request. `Cache-Control: no-store`.",
                    headers: {
                        "Cache-Control": { description: "`no-store`.", schema: { type: "string" } }
                    },
                    content: {
                        "application/json": {
                            schema: {
                                type: "object",
                                required: identityFields,
                                properties: identityProperties
                            },
                            example: identityExample
                        }
                    }
                },
                "401": {
                    ...errorResponse(
                        "No `Authorization` header; or a token that isn't a Bearer token of 43 base64url characters, is unknown or expired, or whose account was deleted or is suspended.",
                        Responses.OAuth.missingAccessToken,
                        Responses.OAuth.invalidAccessToken
                    ),
                    headers: {
                        "WWW-Authenticate": {
                            description:
                                '`Bearer` without an `Authorization` header, else `Bearer error="invalid_token"`.',
                            schema: { type: "string" }
                        }
                    }
                },
                "429": limitedResponse(
                    `A rejected token after ${FAILED_ATTEMPTS_PER_IP} rejected tokens from this IP address in ${failedAttemptsWindow}. A valid token is never limited.`,
                    Responses.tooManyFailedAttempts
                ),
                "500": serverError
            }
        }
    }
};
