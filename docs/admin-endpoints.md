# Admin endpoints

Superuser-only endpoints for managing users, their upload quotas and file size limits, suspensions, MFA and API keys, every upload, short link and paste on the site, and pending registrations, for the site's totals and settings and the day's mail budget, for clearing rate-limit lockouts and for the OAuth clients. The superuser is the account whose e-mail matches `SUPERUSER_EMAIL` (see [dotenv-setup](./dotenv-setup.md)), logged in with the `__Host-VB-AUTH` cookie. The superuser's [API keys](./api-keys.md#scopes) with `admin:read` or `admin:write` work on every route but `DELETE /admin/rate-limits` and the [OAuth client](#oauth-clients) routes, which need the session, and can't [log out](#post-adminusersidlogout) the superuser's own account.

| Route | What it does |
| --- | --- |
| `GET /admin/users` | Lists users with their upload usage and quota |
| `GET /admin/users/:id` | Shows one user's details and how much content they own |
| `PATCH /admin/users/:id` | Renames a user |
| `PATCH /admin/users/:id/upload-quota` | Sets or resets a user's upload quota |
| `PATCH /admin/users/:id/upload-max-file-size` | Sets or resets a user's upload file size limit |
| `PATCH /admin/users/:id/suspension` | Suspends a user or lifts their suspension |
| `GET /admin/users/:id/uploads` | Lists a user's uploads, private ones included |
| `GET /admin/uploads` | Lists every upload site-wide, private ones included, with its owner |
| `GET /admin/short-urls` | Lists every short link with its owner |
| `GET /admin/mail-budget` | Shows how much of today's mail budget is used |
| `DELETE /admin/users/:id` | Deletes a user with their pastes, short links and uploads |
| `POST /admin/users/:id/logout` | Ends a user's session; their API keys keep working |
| `DELETE /admin/users/:id/api-keys` | Revokes every API key of a user |
| `DELETE /admin/users/:id/mfa` | Turns off every MFA method of a user who lost their second factor, and ends their session |
| `GET /admin/stats` | Returns the site's totals and upload settings |
| `PATCH /admin/settings` | Sets or resets the default upload quota and the default per-file upload limit |
| `DELETE /admin/rate-limits` | Clears the rate-limit counters of an e-mail address, a client IP, an OAuth client or several of them, and the address's daily stored counts (wrong codes and mails sent) |
| `GET /admin/pastes` | Lists every paste with a short preview and its owner |
| `GET /admin/pending-registrations` | Lists the sign-ups waiting for their code |
| `DELETE /admin/pending-registrations/:id` | Removes a pending registration before it expires |
| `GET /admin/oauth-clients` | Lists the OAuth clients |
| `POST /admin/oauth-clients` | Registers an OAuth client and answers its secret once |
| `PATCH /admin/oauth-clients/:id` | Changes an OAuth client's name, redirect URIs, scopes or `accountStatus` |
| `POST /admin/oauth-clients/:id/secret` | Replaces an OAuth client's secret |
| `DELETE /admin/oauth-clients/:id` | Deletes an OAuth client with its codes, access tokens and API key app scopes |

Every route answers:

| Status | `error` | When |
| --- | --- | --- |
| `400` | `The request body must be valid JSON: an object or an array.` | The body isn't valid JSON, or isn't an object/array (e.g. `5` or `null`). Checked before anything else, login included |
| `403` | `You must be logged in to perform this action.` | No `__Host-VB-AUTH` cookie, or an unknown or expired session |
| `403` | `You do not have permission to perform this action.` | Logged in, but not as the superuser |
| `500` | `Something went wrong on the server: please try again later.` | Unexpected errors, e.g. the database being down |

## Users

Each user, in `GET /admin/users` and the rename, quota, file size limit and suspension responses, looks like this:

```json
{
    "id": "64b7f0c2a1b2c3d4e5f60718",
    "username": "example",
    "email": "example@example.com",
    "createdAt": "2026-01-15T10:00:00.000Z",
    "isSuperuser": false,
    "suspendedAt": null,
    "uploads": { "usedBytes": 140, "count": 2, "quotaBytes": 10737418240, "hasCustomQuota": false, "maxFileSizeBytes": 104857600, "hasCustomMaxFileSize": false }
}
```

- `createdAt` falls back to the id's timestamp for users made before the field existed.
- `suspendedAt` is when the user was suspended, or `null` while they aren't.
- `quotaBytes` is the user's own quota when `hasCustomQuota` is `true`, otherwise the default quota: the one set through [`PATCH /admin/settings`](#patch-adminsettings), or `UPLOAD_USER_QUOTA_MB` (`10240` MB when unset) while none is.
- `maxFileSizeBytes` is the largest file one of the user's uploads takes: their own limit when `hasCustomMaxFileSize` is `true`, otherwise the default limit: the one set through [`PATCH /admin/settings`](#patch-adminsettings), or `UPLOAD_MAX_FILESIZE` (`100` MB when unset) while none is.

## `GET /admin/users`

Query parameters, all optional:

| Parameter | Values | Default |
| --- | --- | --- |
| `limit` | Integer, `1`–`50` | `20` |
| `page` | Integer, `1` or more | `1` |
| `sortBy` | `usedBytes`, `username` (case-insensitive) or `createdAt` | `usedBytes` |
| `sortOrder` | `asc` or `desc` | `desc` |
| `q` | Case-insensitive part of the username or e-mail address, up to 100 characters and without a NUL character | none |

An invalid value, or a parameter given twice, answers `400` `Invalid value for <parameter>.`, naming the first invalid one in the table's order. An empty `q=` means no filter, while an empty value for any other parameter is invalid. Unknown parameters are ignored.

```json
{
    "users": [{ "id": "64b7f0c2a1b2c3d4e5f60718", "username": "example", "...": "..." }],
    "pagination": { "limit": 20, "page": 1, "total": 1, "pages": 1, "sortBy": "usedBytes", "sortOrder": "desc" }
}
```

`total` counts the users matching `q`. A page past the last one answers `200` with an empty `users`; `pages` is `0` when nothing matches.

## `GET /admin/users/:id`

```json
{
    "user": {
        "id": "64b7f0c2a1b2c3d4e5f60718",
        "username": "example",
        "email": "example@example.com",
        "createdAt": "2026-01-15T10:00:00.000Z",
        "isSuperuser": false,
        "suspendedAt": null,
        "uploads": { "usedBytes": 140, "count": 2, "quotaBytes": 10737418240, "hasCustomQuota": false, "maxFileSizeBytes": 104857600, "hasCustomMaxFileSize": false },
        "hasPassword": true,
        "emailVerified": true,
        "githubLogin": null,
        "pendingEmail": null,
        "mfa": { "email": false, "totp": false, "passkeys": 0, "recoveryCodesLeft": 0 },
        "counts": { "pastes": 3, "shortUrls": 1, "uploads": 2 },
        "apiKeys": [
            {
                "id": "3f0c9a7e5b1d4c2a8e6f0b9d7c5a3e1f",
                "name": "Deploy bot",
                "hint": "x9Qk",
                "scopes": ["pastes:read", "pastes:write"],
                "createdAt": "2026-11-21T10:00:00.000Z",
                "expiresAt": "2027-02-19T10:00:00.000Z",
                "lastUsedAt": null
            }
        ]
    }
}
```

`user` has the shape above, plus:

- `hasPassword`, `emailVerified` and `pendingEmail` work like in `GET /user`: `hasPassword` is `false` for an account that only logs in with GitHub, and `pendingEmail` is the address of an unconfirmed e-mail change that has not expired or used up its 5 tries, otherwise `null`.
- `mfa` works like in `GET /user`: `email` and `totp` are whether e-mail MFA and TOTP are on and `recoveryCodesLeft` how many unused [recovery codes](./mfa.md#recovery-codes) the account has, see [mfa](./mfa.md#account-status), and `passkeys` is how many passkeys the account has, see [passkeys](./passkeys.md).
- `githubLogin` is the linked GitHub username, or `null` without one.
- `counts` is how many pastes, short links and uploads the user owns; `counts.uploads` is the same as `uploads.count`.
- `apiKeys` lists the user's [API keys](./api-keys.md) like [`GET /user/api-keys`](./api-keys.md#get-userapi-keys) does, `[]` without any. Neither a token nor its hash is ever listed.

| Status | `error` | When |
| --- | --- | --- |
| `400` | `Invalid ID format: must be a 24 character HEX string.` | Invalid `:id` |
| `404` | `There is no such user with that ID.` | No such user |

## `PATCH /admin/users/:id`

JSON body:

| Field | Values |
| --- | --- |
| `username` | 2 to 16 characters after trimming, by the same [rules](../README.md#account-rules) as `PATCH /users/:id` |

```json
{ "message": "Username updated successfully.", "user": { "id": "64b7f0c2a1b2c3d4e5f60718", "username": "renamed", "...": "..." } }
```

`user` has the shape above, with the new username. Renaming a user to another case of their own name is allowed. The superuser can rename their own account too: superuser status follows the e-mail, so it is unaffected. `PATCH /users/:id` stays limited to the account's owner.

| Status | `error` | When |
| --- | --- | --- |
| `400` | `Invalid ID format: must be a 24 character HEX string.` | Invalid `:id` |
| `404` | `There is no such user with that ID.` | No such user, checked before `username`, or deleted while the request ran |
| `400` | `You must provide a username.` | `username` is missing, empty or not a string |
| `400` | `The username's too long: it must be between 2 and 16 characters.` | Over 16 UTF-16 code units after trimming (most emoji take 2) |
| `400` | `The username has invalid characters: it can't contain invisible or control characters, or whitespace other than spaces. If you pasted it, type it again by hand: a pasted space can be a no-break space.` | Has a character the [account rules](../README.md#account-rules) don't allow |
| `400` | `The username's too short: it must be between 2 and 16 characters.` | Under 2 characters after trimming, not counting combining marks or a subdivision flag's tags |
| `409` | `This username is already taken.` | Another user has the name, or one that counts as the same (e.g. another case) |

## `PATCH /admin/users/:id/upload-quota`

JSON body:

| Field | Values |
| --- | --- |
| `quotaBytes` | Integer from `0` up to `9007199254740991` (`Number.MAX_SAFE_INTEGER`) bytes, or `null` to go back to the default quota |

```json
{ "message": "Upload quota updated successfully.", "user": { "id": "64b7f0c2a1b2c3d4e5f60718", "...": "..." } }
```

`user` has the shape above, with the new quota. A quota below the user's usage is accepted: their files stay, but every new upload answers `413` (or `409` first while the account is at the 10000-upload cap, `UPLOADS_PER_ACCOUNT` in `src/constants/limits.ts`).

| Status | `error` | When |
| --- | --- | --- |
| `400` | `Invalid ID format: must be a 24 character HEX string.` | Invalid `:id` |
| `404` | `There is no such user with that ID.` | No such user, checked before `quotaBytes`, or deleted while the request ran |
| `400` | `quotaBytes must be a whole number of bytes from 0, or null for the default quota.` | `quotaBytes` is missing, negative, fractional, too large or not a number (e.g. `"100"`) |

## `PATCH /admin/users/:id/upload-max-file-size`

JSON body:

| Field | Values |
| --- | --- |
| `maxFileSizeBytes` | Integer from `1` up to `9007199254740991` (`Number.MAX_SAFE_INTEGER`) bytes, or `null` to go back to the default limit |

```json
{ "message": "Upload file size limit updated successfully.", "user": { "id": "64b7f0c2a1b2c3d4e5f60718", "...": "..." } }
```

`user` has the shape above, with the new limit. The limit replaces the default limit for this user, above or below it, from their next upload: `POST /upload` checks the `Content-Length`, the streamed body and the file against it, its `413` messages name it (in MB when it's a whole number of MB, otherwise in bytes), and `GET /uploads/usage` reports it as `maxFileSizeBytes`. Their stored files stay.

| Status | `error` | When |
| --- | --- | --- |
| `400` | `Invalid ID format: must be a 24 character HEX string.` | Invalid `:id` |
| `404` | `There is no such user with that ID.` | No such user, checked before `maxFileSizeBytes`, or deleted while the request ran |
| `400` | `maxFileSizeBytes must be a whole number of bytes from 1, or null for the default limit.` | `maxFileSizeBytes` is missing, zero, negative, fractional, too large or not a number (e.g. `"100"`) |

## `PATCH /admin/users/:id/suspension`

JSON body:

| Field | Values |
| --- | --- |
| `suspended` | `true` to suspend the user, `false` to lift the suspension |

```json
{ "message": "User suspended successfully: their session was ended.", "user": { "id": "64b7f0c2a1b2c3d4e5f60718", "...": "..." } }
```

`user` has the shape above. Lifting a suspension answers `User unsuspended successfully.` with `suspendedAt` back to `null`.

- Suspending ends the user's session, so their `__Host-VB-AUTH` cookie answers `403` from then on, and voids their pending password reset codes and links, e-mail change and GitHub link start, which then answer like expired ones. It also deletes their [API keys](./api-keys.md) the [OAuth sign-in codes](./oauth.md#codes) they approved but no app has exchanged yet, and the [OAuth access tokens](./oauth.md#access-tokens) apps got for them. Lifting a suspension clears the same fields again, so nothing started around the suspension carries over and the user logs in afresh. Lifting it for a user who isn't suspended changes nothing and answers the same `200`. Suspending a suspended user again keeps the first `suspendedAt`.
- A suspended user can't log in: `POST /auth/login` answers `403` `This account is suspended: it can't log in until the superuser lifts the suspension.`, but only after the right password, so a wrong one still gets the usual `403` and doesn't reveal the suspension. GitHub login redirects with `oauthError=accountSuspended` (see [github-oauth-setup](./github-oauth-setup.md#errors)).
- `POST /auth/password-reset` and `POST /auth/register/resend` mail nothing for a suspended user's address and answer like for any other address: the same `200`, and for the resend, once the daily mail limit refuses registration mail, the same `503` (with `reason: "mailBudget"` and `retryAfter`) as every address. `POST /auth/register` still mails a code to the address as for any existing account, and that code can't create an account (`409`).
- Their pastes, short URLs and uploads stay up.

| Status | `error` | When |
| --- | --- | --- |
| `400` | `Invalid ID format: must be a 24 character HEX string.` | Invalid `:id` |
| `404` | `There is no such user with that ID.` | No such user, checked before `suspended`, or deleted while the request ran |
| `400` | `suspended must be true or false.` | `suspended` is missing or not a boolean (e.g. `"true"` or `1`) |
| `409` | `The superuser's account can't be suspended.` | The user is the superuser |

## `GET /admin/users/:id/uploads`

Query parameters, all optional, with the same rules as `GET /admin/users`:

| Parameter | Values | Default |
| --- | --- | --- |
| `limit` | Integer, `1`–`50` | `20` |
| `page` | Integer, `1` or more | `1` |
| `sortBy` | `uploadedOn`, `originalFileName` (case-insensitive) or `fileSize` | `uploadedOn` |
| `sortOrder` | `asc` or `desc` | `desc` |
| `visibility` | `public` or `private` | both |
| `q` | Case-insensitive part of the original file name, up to 100 characters and without a NUL character | none |

A private upload's `url` is signed and opens the file on the cdn for 1 hour, see [cdn-setup](./cdn-setup.md).

```json
{
    "user": { "id": "64b7f0c2a1b2c3d4e5f60718", "username": "example" },
    "uploads": [
        {
            "id": "64b7f1d3b2c3d4e5f6071829",
            "originalFileName": "photo.png",
            "extension": ".png",
            "mimeType": "image/png",
            "fileSize": 70,
            "visibility": "private",
            "url": "https://cdn.vb2007.hu/useruploads/64b7f0c2a1b2c3d4e5f60718/64b7f1d3b2c3d4e5f6071829.png?expires=1768475100&sig=<signature>",
            "uploadedOn": "2026-01-15T10:05:00.000Z",
            "updatedOn": "2026-01-15T10:05:00.000Z"
        }
    ],
    "pagination": { "limit": 20, "page": 1, "total": 1, "pages": 1, "sortBy": "uploadedOn", "sortOrder": "desc" }
}
```

| Status | `error` | When |
| --- | --- | --- |
| `400` | `Invalid ID format: must be a 24 character HEX string.` | Invalid `:id` |
| `400` | `Invalid value for <parameter>.` | An invalid query parameter, checked before the user exists |
| `404` | `There is no such user with that ID.` | No such user |

## `GET /admin/uploads`

Every user's uploads, private ones included. Takes the query parameters of [`GET /admin/users/:id/uploads`](#get-adminusersiduploads) with the same defaults and rules, except that `q` also matches a case-insensitive part of the owner's username.

The owner match only covers the 100 shortest usernames that contain `q` (`OWNER_SEARCH_MAX_USERS` in `src/constants/limits.ts`), the oldest account first among names of the same length, so the list stays fast. Every matching user counts toward the 100, whether or not they own anything. A `q` that's part of more usernames misses the uploads of the rest, while a full username always finds its owner. `total` counts what the capped match finds, so it stays consistent with the pages.

`total` is an exact count of the matching uploads (a Prisma `$count`), with or without filters.

```json
{
    "uploads": [
        {
            "id": "64b7f1d3b2c3d4e5f6071829",
            "originalFileName": "photo.png",
            "...": "...",
            "owner": { "id": "64b7f0c2a1b2c3d4e5f60718", "username": "example" }
        }
    ],
    "pagination": { "limit": 20, "page": 1, "total": 1, "pages": 1, "sortBy": "uploadedOn", "sortOrder": "desc" }
}
```

Each upload has the shape above plus `owner`, which is `null` when the owner's account no longer exists. There's no separate moderation route: the superuser reads, edits and deletes any upload through `GET`, `PATCH` and `DELETE /upload/:id`, which let it past the owner check.

| Status | `error` | When |
| --- | --- | --- |
| `400` | `Invalid value for <parameter>.` | An invalid query parameter |

## `GET /admin/short-urls`

Query parameters, all optional, validated like `GET /shortenUrls`, with the general rules of `GET /admin/users`:

| Parameter | Values | Default |
| --- | --- | --- |
| `limit` | Integer, `1`–`50` | `20` |
| `page` | Integer, `1` or more | `1` |
| `sortBy` | `addedOn` only | `addedOn` |
| `sortOrder` | `asc` or `desc` | `desc` |
| `q` | Case-insensitive part of the code, the target URL or the owner's username, up to 100 characters and without a NUL character. The owner match is capped like in [`GET /admin/uploads`](#get-adminuploads) | none |

```json
{
    "shortUrls": [
        {
            "shortenedUrl": "aB3dE9",
            "originalUrl": "https://example.com/",
            "addedOn": "2026-01-15T10:10:00.000Z",
            "owner": { "id": "64b7f0c2a1b2c3d4e5f60718", "username": "example" }
        }
    ],
    "pagination": { "limit": 20, "page": 1, "total": 1, "pages": 1, "sortBy": "addedOn", "sortOrder": "desc" }
}
```

`owner` is `null` when the user no longer exists. `total` is an exact count, like in [`GET /admin/uploads`](#get-adminuploads). To delete any of these links, the superuser uses the regular `DELETE /shortenUrl/:shortenedUrl` route, which lets it delete links it doesn't own.

| Status | `error` | When |
| --- | --- | --- |
| `400` | `Invalid value for <parameter>.` | An invalid query parameter |

## `GET /admin/mail-budget`

Reports the [daily mail limit](./email-setup.md#limits) as this API process counts it:

```json
{
    "sentToday": 12,
    "dailyLimit": 250,
    "warningAt": 200,
    "registrationStopsAt": 200,
    "passwordResetStopsAt": 225,
    "resetsAt": "2026-11-06T00:00:00.000Z"
}
```

| Field | Meaning |
| --- | --- |
| `sentToday` | Mails sent, or being handed to SMTP, since the last UTC midnight or restart, whichever is later. A send counts from when it starts and is taken back if it fails; mail that isn't sent doesn't count, except that a registration resend, and a password reset while the count is below `registrationStopsAt`, counts from its request, whether or not a code goes out or its send fails, unless SMTP isn't set or the address is on a reserved test domain (see [Limits](./email-setup.md#limits)) |
| `dailyLimit` | `MAIL_DAILY_LIMIT`, `250` when unset or not a positive integer in plain decimal digits. At it, every mail is refused |
| `warningAt` | 80 % of `dailyLimit`, rounded up. From it, the API logs a warning once a day |
| `registrationStopsAt` | `dailyLimit` less a fifth (rounded up). From it, registration codes and their resends are refused, while mail to existing accounts goes on |
| `passwordResetStopsAt` | `dailyLimit` less a tenth (rounded up). From it, password reset codes are refused, while e-mail change codes and the notices go on |
| `resetsAt` | The next UTC midnight, when `sentToday` starts again from `0` |

The count lives in memory: it starts again from `0` on every restart (deploys included), counts only this API process, and doesn't know about mail the SMTP provider counted elsewhere, so it can be below the provider's own count for the day (see [Brevo's quota](./email-setup.md#brevos-quota)).

## `DELETE /admin/users/:id`

Deletes the user with everything they own: their pastes, short links, upload records and upload folder (`<UPLOAD_DISK_DIRECTORY>/<id>`). There's no password re-check: the superuser's session is the guard. The user's session ends with the account, so their `__Host-VB-AUTH` cookie answers `403` afterwards.

```json
{ "message": "User deleted successfully." }
```

| Status | `error` | When |
| --- | --- | --- |
| `400` | `Invalid ID format: must be a 24 character HEX string.` | Invalid `:id` |
| `404` | `There is no such user with that ID.` | No such user |
| `409` | `The superuser's own account can't be deleted.` | `:id` is the superuser's account |

## `POST /admin/users/:id/logout`

No body. Removes the user's session, so their `__Host-VB-AUTH` cookie answers `403` on every device from the next request on. It doesn't clear the caller's cookie, but called with the superuser's own id it ends the superuser's session too. An [API key](./api-keys.md) can't do that: with the superuser's own id it answers `409`, so a leaked key can't keep logging the superuser out. A user can only have one session at a time, so this ends all of them; it answers `200` as well when the user wasn't logged in. It also cancels a login waiting for its [MFA](./mfa.md#the-challenge) second step. It doesn't touch the user's [API keys](./api-keys.md), which keep working: revoke them with [`DELETE /admin/users/:id/api-keys`](#delete-adminusersidapi-keys).

```json
{ "message": "User logged out successfully.", "user": { "id": "64b7f0c2a1b2c3d4e5f60718", "username": "example" } }
```

| Status | `error` | When |
| --- | --- | --- |
| `400` | `Invalid ID format: must be a 24 character HEX string.` | Invalid `:id` |
| `404` | `There is no such user with that ID.` | No such user |
| `409` | `An API key can't log out the superuser's own account: use the session instead.` | An API key sent the superuser's own id |

## `DELETE /admin/users/:id/api-keys`

No body. Deletes every [API key](./api-keys.md) of the user in one write. The user's session stays, so when the account may be in the wrong hands, also end it with [`POST /admin/users/:id/logout`](#post-adminusersidlogout). It works on the superuser's own account too: revoking only takes access away, like [`POST /admin/users/:id/logout`](#post-adminusersidlogout) with the session, unlike the deletion, suspension and MFA reset, which refuse the superuser. `revoked` is how many keys were deleted; it answers `200` with `0` when the user had none. When it revoked any, the user's address gets a [security notice](./email-setup.md#security-notices) that the admin revoked their API keys.

```json
{ "message": "User's API keys revoked successfully.", "user": { "id": "64b7f0c2a1b2c3d4e5f60718", "username": "example" }, "revoked": 2 }
```

| Status | `error` | When |
| --- | --- | --- |
| `400` | `Invalid ID format: must be a 24 character HEX string.` | Invalid `:id` |
| `404` | `There is no such user with that ID.` | No such user |

## `DELETE /admin/users/:id/mfa`

No body. For a user who lost their second factor: turns off every [MFA](./mfa.md) method, unsetting what each method in the registry stores (`storedPaths`) and what only this reset clears (`resetPaths`, for e-mail MFA its mail count `mfaEmailSends` and mail cooldown), so methods added later are covered too. It also removes a login waiting for its second step, so that `__Host-VB-MFA` cookie answers `403`, clears the account's daily wrong-code count (`mfaFailures`) and ends the user's session like [`POST /admin/users/:id/logout`](#post-adminusersidlogout) and deletes their [API keys](./api-keys.md), all in one write, so they log in again with only their password (or GitHub). Passkeys stay, and `mfa.passkeys` keeps counting them. There's no password re-check: the superuser's session is the guard. It answers `200` as well when no method was on. After the reset the user's address gets a [security notice](./email-setup.md#security-notices) that the admin reset their MFA, also when no method was on.

```json
{ "message": "User's MFA reset successfully: every method is off and their session was ended." }
```

| Status | `error` | When |
| --- | --- | --- |
| `400` | `Invalid ID format: must be a 24 character HEX string.` | Invalid `:id` |
| `404` | `There is no such user with that ID.` | No such user, or deleted while the request ran |
| `409` | `The superuser's own MFA can't be reset here: turn its methods off from the account.` | `:id` is the superuser's account |

A superuser who lost their own second factor can't log in to call this, so they clear the account's MFA fields (the same ones as above) in the database directly.

## `GET /admin/stats`

No parameters.

```json
{
    "users": 42,
    "pastes": 120,
    "shortUrls": 35,
    "uploads": { "total": 80, "public": 12, "private": 68, "storedBytes": 524288000 },
    "pendingRegistrations": 3,
    "settings": {
        "defaultUploadQuotaBytes": 10737418240,
        "maxFileSizeBytes": 104857600,
        "hasCustomDefaultUploadQuota": false,
        "hasCustomMaxFileSize": false,
        "envDefaults": { "defaultUploadQuotaBytes": 10737418240, "maxFileSizeBytes": 104857600 }
    }
}
```

- `users`, `pastes` and `shortUrls` count every user, paste and short URL, the superuser's included. They're exact counts (a Prisma `$count`).
- `uploads.total` counts every upload, `public` and `private` those with that visibility (uploads without a stored visibility count as private, like everywhere else), and `storedBytes` is the sum of their file sizes.
- `pendingRegistrations` counts the sign-ups waiting for their e-mail code whose 24-hour registration hasn't expired yet, even if their 15-minute code has (a new one can still be sent).
- `settings.defaultUploadQuotaBytes` is the quota of users without their own: the one set through [`PATCH /admin/settings`](#patch-adminsettings), or `UPLOAD_USER_QUOTA_MB` (`10240` MB when unset) while none is.
- `settings.maxFileSizeBytes` is the largest file one upload takes for users without their own limit: the one set through [`PATCH /admin/settings`](#patch-adminsettings), or `UPLOAD_MAX_FILESIZE` (`100` MB when unset) while none is.
- `settings.hasCustomDefaultUploadQuota` and `settings.hasCustomMaxFileSize` say whether each is stored through [`PATCH /admin/settings`](#patch-adminsettings), and turn `false` once it's reset with `null`.
- `settings.envDefaults` holds `UPLOAD_USER_QUOTA_MB` and `UPLOAD_MAX_FILESIZE` in bytes, the values a reset with `null` goes back to.

## `PATCH /admin/settings`

JSON body with one or both fields (unknown fields are ignored, a field left out keeps its setting):

| Field | Values |
| --- | --- |
| `defaultUploadQuotaBytes` | Integer from `0` up to `9007199254740991` (`Number.MAX_SAFE_INTEGER`) bytes, or `null` to go back to `UPLOAD_USER_QUOTA_MB` |
| `maxFileSizeBytes` | The default file size limit, for users without their own: integer from `1` up to `9007199254740991` (`Number.MAX_SAFE_INTEGER`) bytes, or `null` to go back to `UPLOAD_MAX_FILESIZE` |

```json
{
    "message": "Settings updated successfully.",
    "settings": {
        "defaultUploadQuotaBytes": 21474836480,
        "maxFileSizeBytes": 524288000,
        "hasCustomDefaultUploadQuota": true,
        "hasCustomMaxFileSize": true,
        "envDefaults": { "defaultUploadQuotaBytes": 10737418240, "maxFileSizeBytes": 104857600 }
    }
}
```

`settings` holds the values now in effect, whether each is stored and the environment defaults, like [`GET /admin/stats`](#get-adminstats). Both are stored in the `settings` collection and read on every use, so they apply at once: the default quota to every user without their own quota, the default file size limit to every upload that starts afterwards from a user without their own limit (its `413` messages give the new limit), to their `GET /uploads/usage` and to the admin user answers. A default below a user's usage is accepted: their files stay, but every new upload answers `413` (or `409` first while the account is at the 10000-upload cap, `UPLOADS_PER_ACCOUNT` in `src/constants/limits.ts`).

| Status | `error` | When |
| --- | --- | --- |
| `400` | `Nothing to update: send defaultUploadQuotaBytes or maxFileSizeBytes.` | Neither field was sent |
| `400` | `defaultUploadQuotaBytes must be a whole number of bytes from 0, or null to go back to UPLOAD_USER_QUOTA_MB.` | `defaultUploadQuotaBytes` is negative, fractional, too large or not a number (e.g. `"100"`) |
| `400` | `maxFileSizeBytes must be a whole number of bytes from 1, or null to go back to UPLOAD_MAX_FILESIZE.` | `maxFileSizeBytes` is below `1`, fractional, too large or not a number. Checked after `defaultUploadQuotaBytes`, and nothing is stored when either is invalid |

## `DELETE /admin/rate-limits`

Clears the in-memory [rate-limit](../README.md#account-rules) counters (`src/middlewares/rateLimit.ts`) of an e-mail address, a client IP, an OAuth client or several of them, e.g. for an owner locked out of `POST /auth/login`, and with an `email` also the address's daily counts stored in the database (wrong codes and mails sent, see [email-setup](./email-setup.md#limits)). JSON body, at least one field:

| Field | Values |
| --- | --- |
| `email` | String that isn't blank, normalised like the limiters do (trimmed, lowercase) |
| `ip` | IPv4 or IPv6 address. An IPv6 address clears its whole /56 for the per-IP limiters and its /48 for `loginPerAccount`, like the limiters count it |
| `clientId` | A registered [OAuth client](./oauth.md#client-registry)'s id, else `400` |

Each limiter is keyed by one of these, and a request clears every limiter keyed by a field it gives (`loginPerAccount` needs the `email`, and the `ip` only to narrow it to one client IP). The limiters keyed by the account and the stored daily counts are found through the `email`: those of the account using the address and of a registration waiting for it. Only an account's current address reaches it, not an earlier one or an address it's waiting to change to. Without an account or waiting registration for the address, they're skipped. A registration past its 24 hours counts as gone, as in `GET /admin/pending-registrations`. To lift a usual login lockout (`loginPerAccount`, 10 per address from one IP), send the `email` alone to clear it from every IP, or both `email` and `ip` to clear it from that IP only.

| Limiter | Key | What it limits |
| --- | --- | --- |
| `loginPerIp` | `ip` | Failed `POST /auth/login` per client IP |
| `loginPerAccount` | `email`, with or without `ip` | Failed `POST /auth/login` per address from one client IP |
| `loginPerEmail` | `email` | Failed `POST /auth/login` per address from all IPs, with or without a `VB-DEVICE` cookie (each remembered device is counted on its own) |
| `codeChecksPerIp` | `ip` | Wrong codes for `POST /auth/register/verify` and `POST /auth/password-reset/confirm`, and wrong `POST /auth/mfa/verify` codes and passkeys and `POST /auth/mfa/verify-link` tokens, per client IP |
| `codeChecksPerEmail` | `email` | Wrong codes for the same two routes per address |
| `resetLinkChecksPerIp` | `ip` | Rejected `POST /auth/password-reset/confirm-link` tokens per client IP |
| `mailSendsPerIp` | `ip` | E-mails sent per client IP |
| `usernameChecksPerIp` | `ip` | `GET /auth/username-available` checks per client IP |
| `accountCodeChecksPerIp` | `ip` | Wrong `POST /user/email/confirm` and `POST /user/mfa/totp/confirm` codes per client IP |
| `accountCodeChecksPerAccount` | `email` (the account's) | Wrong `POST /user/email/confirm` and `POST /user/mfa/totp/confirm` codes per account |
| `passwordChecksPerIp` | `ip` | Failed password checks of the logged-in routes per client IP |
| `passwordChecksPerAccount` | `email` (the account's) | Failed password checks of `PATCH /user/password`, `PATCH /user/email`, `DELETE /user`, `POST`/`DELETE /auth/github/link`, `PUT`/`DELETE /user/mfa/email`, `POST`/`DELETE /user/mfa/totp`, `POST /user/passkeys/options`, `DELETE /user/passkeys/:id`, `POST /user/mfa/recovery-codes`, `POST /user/api-keys` and `POST /user/api-keys/:id/rotate` per account |
| `passkeyOptionsPerIp` | `ip` | `POST /auth/passkey/options`, `POST /user/passkeys/options` and `POST /auth/mfa/passkey/options` requests per client IP |
| `passkeyLoginsPerIp` | `ip` | Failed `POST /auth/passkey` logins per client IP |
| `apiKeyChecksPerIp` | `ip` | Rejected (malformed, unknown or expired) [API keys](./api-keys.md#authenticating-with-a-key) per client IP |
| `clientChecksPerIp` | `ip` | Rejected [OAuth client](./oauth.md#client-authentication) credentials per client IP |
| `accountStatusPerClient` | `clientId` | [`POST /oauth/accounts/status`](./oauth.md#limits) requests per OAuth client |
| `authorizationsPerAccount` | `email` (the account's) | [`POST /oauth/authorize`](./oauth.md#limits) requests per account |
| `tokenExchangesPerClient` | `clientId` | Failed [`POST /oauth/token`](./oauth.md#limits) exchanges per OAuth client |
| `inactiveIntrospectionsPerClient` | `clientId` | Inactive [`POST /oauth/introspect`](./oauth.md#limits) answers per OAuth client |
| `accessTokenChecksPerIp` | `ip` | Rejected [`GET /oauth/userinfo`](./oauth.md#limits) access tokens per client IP |
| `passwordResetCodeFailures` | `email` (the account's) | Stored: wrong `POST /auth/password-reset/confirm` codes a day |
| `emailChangeCodeFailures` | `email` (the account's) | Stored: wrong `POST /user/email/confirm` codes a day |
| `emailChangeSends` | `email` (the account's) | Stored: `PATCH /user/email` codes mailed a day |
| `registrationCodeFailures` | `email` (the waiting registration's) | Stored: wrong `POST /auth/register/verify` codes a day |
| `mfaCodeFailures` | `email` (the account's) | Stored: wrong `POST /auth/mfa/verify` codes and passkeys and `POST /auth/mfa/verify-link` tokens a day |
| `mfaEmailSends` | `email` (the account's) | Stored: `POST /auth/mfa/email` mails a day |
| `securityNotices` | `email` (the account's) | Stored: [security notices](./email-setup.md#security-notices) mailed a day |

```json
{ "message": "Rate limits cleared.", "cleared": ["loginPerIp", "loginPerAccount", "loginPerEmail"] }
```

`cleared` names the limiters and stored counts that had counted requests for the key in a window that hasn't ended yet, in the table's order, and is empty when none had. A stored count is removed even when its day is up, but only named while it's still counting.

- The in-memory counters only live in this API process: another instance has its own, and a restart clears them all. The stored daily counts are shared and survive restarts.
- An `email` also clears the counters `loginPerEmail` keeps for logins with a valid `VB-DEVICE` cookie (one per remembered device), with or without an `ip`. Without an `ip`, it also clears `loginPerAccount` for every client IP, not just one. The other limiters are cleared by their exact key.
- An `email` clears the limiters keyed by the account and the stored daily counts with or without an `ip`: an `ip` can't narrow them. An `ip` alone leaves them as they are.
- So `cleared` can show whether an address has an account or a waiting registration, which only the superuser sees.
- It needs the superuser's session, not an [API key](./api-keys.md#scopes): it clears the brute-force limits of any account, the superuser's own included, so a leaked key could otherwise guess the superuser's password without bound.

| Status | `error` | When |
| --- | --- | --- |
| `400` | `Send an email, an ip, a clientId or several of them to clear their rate limits.` | None of `email`, `ip` and `clientId` is given |
| `400` | `email must be a non-empty string.` | `email` is empty, only whitespace or isn't a string |
| `400` | `ip must be a valid IPv4 or IPv6 address.` | `ip` isn't an IP address, checked after `email` |
| `400` | `clientId must be the id of a registered OAuth client.` | `clientId` isn't a string or a registered OAuth client's id, checked after `ip` |
| `403` | `This action needs a logged-in session: API keys aren't accepted here.` | Any `Authorization` header, even next to a valid session |

## `GET /admin/pastes`

Lists every paste on the site for moderation. Query parameters, all optional, with the same rules as `GET /admin/users`:

| Parameter | Values | Default |
| --- | --- | --- |
| `limit` | Integer, `1`–`50` | `20` |
| `page` | Integer, `1` or more | `1` |
| `sortBy` | `addedOn` | `addedOn` |
| `sortOrder` | `asc` or `desc` | `desc` |
| `q` | Case-insensitive part of the owner's username or of the language, up to 100 characters and without a NUL character. The owner match is capped like in [`GET /admin/uploads`](#get-adminuploads) | none |

```json
{
    "pastes": [
        {
            "id": "64b7f2e4c3d4e5f607182930",
            "language": "typescript",
            "preview": "const answer: number = 42;",
            "addedOn": "2026-01-15T10:10:00.000Z",
            "owner": { "id": "64b7f0c2a1b2c3d4e5f60718", "username": "example" }
        }
    ],
    "pagination": { "limit": 20, "page": 1, "total": 1, "pages": 1, "sortBy": "addedOn", "sortOrder": "desc" }
}
```

- `preview` is the first 100 characters (code points) of the paste; the full content stays on `GET /paste/:id`.
- `language` is `null` for a paste without one.
- `owner` is `null` for a paste whose owner no longer exists. Such a paste is still listed, but only `q` matching its language finds it.
- `total` is an exact count, like in [`GET /admin/uploads`](#get-adminuploads).
- Deleting an account, with `DELETE /user` or `DELETE /admin/users/:id`, removes its pastes too, so `owner: null` only appears when a user record disappears some other way.
- Deleting a paste reuses `DELETE /paste/:id`, which the superuser may call for any paste.

| Status | `error` | When |
| --- | --- | --- |
| `400` | `Invalid value for <parameter>.` | An invalid query parameter |

## `GET /admin/pending-registrations`

Lists the sign-ups started with `POST /auth/register` whose code hasn't been verified yet and whose 24-hour registration hasn't expired, like the `pendingRegistrations` count of [`GET /admin/stats`](#get-adminstats). A pending registration only holds the e-mail address: the username and password are given at `POST /auth/register/verify`. The code, its attempts and failed guesses are never returned.

Query parameters, all optional, with the same rules as `GET /admin/users`:

| Parameter | Values | Default |
| --- | --- | --- |
| `limit` | Integer, `1`–`50` | `20` |
| `page` | Integer, `1` or more | `1` |
| `q` | Case-insensitive part of the e-mail address, up to 100 characters and without a NUL character | none |

```json
{
    "pendingRegistrations": [
        { "id": "64b7f2e4c3d4e5f60718293a", "email": "example@example.com", "expiresAt": "2026-01-16T10:00:00.000Z" }
    ],
    "pagination": { "limit": 20, "page": 1, "total": 1, "pages": 1 }
}
```

- The newest sign-ups come first, by `expiresAt`: 24 hours after the last `POST /auth/register` for the address. Resending the code doesn't move it.
- `total` counts the pending registrations matching `q`. A page past the last one answers `200` with an empty `pendingRegistrations`; `pages` is `0` when nothing matches.

| Status | `error` | When |
| --- | --- | --- |
| `400` | `Invalid value for <parameter>.` | An invalid query parameter |

## `DELETE /admin/pending-registrations/:id`

Removes a pending registration before its 24-hour expiry, with its code and its daily count of wrong codes. The removed code no longer verifies, and a verification already past its code check fails with `400` `The code is wrong, expired or already used: check it or request a new one.` instead of creating the account; once the account is created, the delete answers `404`.

The address can start registering again straight away. Verifying can still answer `429` for up to 15 minutes after earlier wrong guesses, as the per-address limit on wrong codes (see the [account rules](../README.md#account-rules)) is kept in the API's memory, not on the pending registration. [`DELETE /admin/rate-limits`](#delete-adminrate-limits) with the `email` clears it (`codeChecksPerEmail`).

```json
{ "message": "Pending registration removed successfully." }
```

| Status | `error` | When |
| --- | --- | --- |
| `400` | `Invalid ID format: must be a 24 character HEX string.` | Invalid `:id` |
| `404` | `There is no such pending registration with that ID.` | No such pending registration, e.g. already verified, removed or expired |

## OAuth clients

The [OAuth client registry](./oauth.md#client-registry), stored in the `oauthclients` collection. These routes need the superuser's session: any `Authorization` header answers `403` `This action needs a logged-in session: API keys aren't accepted here.`. Every change applies at once, no restart needed. A client answers as:

```json
{ "id": "example-app", "name": "Example app", "redirectUris": ["https://app.example.com/login/callback"], "scopes": ["submit"], "accountStatus": false, "source": "database", "createdAt": "2026-01-15T10:00:00.000Z", "updatedAt": "2026-01-15T10:00:00.000Z" }
```

`scopes` holds the client's own scope names, without the `<id>:` prefix of their app scopes. `source` is `database`, or `env` for a client only `OAUTH_CLIENTS` lists, whose `createdAt` and `updatedAt` are `null` and which these routes refuse to change, rotate or delete (`409` `This client comes from OAUTH_CLIENTS and can't be changed here: edit the variable and restart the API.`). The secret hash is never answered.

The body fields are checked in this order, each with its own `400`:

| `error` | When |
| --- | --- |
| `Unknown field <field>: send only <the route's fields>.` | A field the route doesn't take (`id`, `secretHash` and `source` included for `PATCH`; `secretHash` and `source` for `POST`) |
| `id must be 1-64 lowercase letters, digits or hyphens, starting with a letter or digit.` | `POST` only |
| `id <id> is taken by the API key scopes.` | `POST` only: `account`, `pastes`, `shorturls`, `uploads` or `admin` |
| `name must be a non-empty string.` | Missing (on `POST`), blank or not a string |
| `redirectUris must be a list of https URLs, or http ones on localhost, 127.0.0.1 or [::1], without a fragment.` | |
| `scopes must be a list of distinct names of 1-64 lowercase letters, digits or hyphens each, starting with a letter or digit.` | |
| `accountStatus must be true or false.` | |

### `GET /admin/oauth-clients`

Answers `{ "clients": [...] }`, every stored and env client sorted by id.

### `POST /admin/oauth-clients`

JSON body `{ id, name, redirectUris?, scopes?, accountStatus? }`; the lists default to empty and `accountStatus` to `false`. Answers `201` with `Cache-Control: no-store`, the client and its new secret (32 random bytes as hex), shown only here:

```json
{ "client": { "id": "example-app", "...": "..." }, "secret": "<64 hex digits>" }
```

| Status | `error` | When |
| --- | --- | --- |
| `400` | See the table above | An invalid body |
| `409` | `An OAuth client with this id already exists.` | A stored or env client has the id |

### `PATCH /admin/oauth-clients/:id`

JSON body with any of `name`, `redirectUris`, `scopes` and `accountStatus`. Answers `200` `{ "client": {...} }`. Removing a scope also removes its app scope `<id>:<scope>` from every API key holding it; a key left without scopes stays listed and works nowhere.

| Status | `error` | When |
| --- | --- | --- |
| `404` | `There is no such OAuth client.` | No client has the id |
| `409` | `This client comes from OAUTH_CLIENTS and can't be changed here: edit the variable and restart the API.` | An env client |
| `400` | `Nothing to update: send name, redirectUris, scopes or accountStatus.` | An empty body, or one that isn't an object. Checked after `404` and `409` |
| `400` | See the table above | An invalid field |

### `POST /admin/oauth-clients/:id/secret`

No body. Replaces a stored client's secret: the old one stops working at once. Answers `200` `{ "secret": "<64 hex digits>" }` with `Cache-Control: no-store`, `404` or `409` like `PATCH`.

### `DELETE /admin/oauth-clients/:id`

Deletes a stored client, so its credentials stop working at once, with its pending authorization codes and access tokens, and removes its app scopes from every API key. Answers `200` `{ "message": "OAuth client deleted successfully." }`, `404` or `409` like `PATCH`. If `OAUTH_CLIENTS` also lists the id, that env client takes its place: remove it from the variable too.
