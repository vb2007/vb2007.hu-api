# vb2007.hu-api

<div align="center">

[![Release & Deploy](https://github.com/vb2007/vb2007.hu-api/actions/workflows/release.yml/badge.svg)](https://github.com/vb2007/vb2007.hu-api/actions/workflows/release.yml) [![Docker Build](https://github.com/vb2007/vb2007.hu-api/actions/workflows/docker-build.yml/badge.svg)](https://github.com/vb2007/vb2007.hu-api/actions/workflows/docker-build.yml)

[![API Unit Tests](https://github.com/vb2007/vb2007.hu-api/actions/workflows/unit-tests.yml/badge.svg)](https://github.com/vb2007/vb2007.hu-api/actions/workflows/unit-tests.yml) [![CodeQL](https://github.com/vb2007/vb2007.hu-api/actions/workflows/github-code-scanning/codeql/badge.svg)](https://github.com/vb2007/vb2007.hu-api/actions/workflows/github-code-scanning/codeql)

</div>

## About

A simple API for my personal website, written with Express.js and some other packages.

This project was made for replacing the first version of my site written in PHP: [vb2007.hu-php](https://github.com/vb2007/vb2007.hu-php)

The API is mainly - but not only - used on the project's frontend: [vb2007.hu-vue](https://github.com/vb2007/vb2007.hu-vue)

Every unexpected error (e.g. the database being down) answers `500` with JSON `{"error": "Something went wrong on the server: please try again later."}`: handlers pass it to `handleRequestError` (`src/middlewares/index.ts`), which logs it and keeps its details out of the response.

Request bodies over a limit answer `413` with `Connection: close`, as soon as the limit is passed rather than once the whole body has arrived:

- A JSON body over 100 KB (`JSON_BODY_MAX_BYTES` in `src/constants/limits.ts`) answers `{"error": "request entity too large"}`: right away when its `Content-Length` is over the limit, otherwise once the streamed body passes it. A gzip or deflate body counts its bytes as received against the same limit, so a compressed body only just over 100 KB is refused even if it would inflate to less. One that inflates past the limit gets the same `413` once read, which is at most 100 KB, and keeps its connection open.
- `POST /upload` checks the size after the login check (a logged-out upload still gets `403`). The size limit is the uploader's own file size limit when the superuser set one, otherwise the default limit: `UPLOAD_MAX_FILESIZE` until the superuser sets another (see [admin-endpoints](./docs/admin-endpoints.md#patch-adminsettings)). A `Content-Length` over that limit plus 64 KB for the multipart framing (`UPLOAD_MULTIPART_OVERHEAD_BYTES`) answers `{"error": "The upload is larger than the <n> MB file size limit allows."}` right away, even when the file itself fits, and so does a streamed body once it passes that size. Otherwise a file passing the limit while it streams answers `{"error": "The file is larger than the <n> MB limit."}`, once the partial file is removed. A limit that isn't a whole number of MB is named in bytes (`<n> byte`).
- Behind Cloudflare, `POST /upload` can't take a body over 100 MB on the Free and Pro plans, whatever the file size limit is: Cloudflare answers an HTML `413` before the request reaches the API. Files over about 90 MB go through the resumable [chunked uploads](#chunked-uploads) instead.
- `POST /upload` takes one `file` and one other field (`visibility`). A second field, a second file or a file under another name answers `400` (`Too many fields`, `Too many files`, `Unexpected file field`) as soon as its part starts, a part without a name or a field value over 1 MB (`Field name missing`, `Field value too long`) once that part ends, and a malformed part header (`Malformed part header`) right away, each once any stored file is removed. When the rest of the body has already arrived by then, the answer keeps the connection open instead.

Any answer sent before the request body has fully arrived closes the connection the same way, like a `403` to a logged-out upload or a `400` to a body that isn't JSON. An answer to a body that has been read in full keeps the connection open. A small body answered before it has been parsed, like one sent with a logged-out upload, closes it too, which only costs the client a new connection.

With `Expect: 100-continue`, the API sends `100 Continue` only once it starts reading the body, so a request answered before that, like the `413` and `403` above, gets its answer without one and the client never sends the body.

After such an answer, the API closes its side of the connection and discards what still arrives until the client closes too, for 5 s at most, so the client can read the answer before the connection is dropped; while the API shuts down, it stops 1 s before the 8 s shutdown deadline at the latest, and a connection lingering after an early answer to a body that hadn't fully arrived is left to finish its linger when the signal comes instead of being closed. Requests pipelined on one connection run one at a time, each once the answer before it is done, so those after such an answer are neither run nor answered. At most 32 pipelined requests wait in the queue behind the one being answered (`PIPELINED_REQUESTS_MAX` in `src/constants/limits.ts`): once the ones before it are answered, the next one gets `429` with `Connection: close` and `{"error": "Too many requests were sent without waiting for an answer: send them one at a time."}`, which ends the connection, and the ones after it are dropped without an answer.

### Account rules

- Registering takes two steps, so every account's e-mail address is confirmed. `POST /auth/register` with `{"username", "email", "password"}` checks them as before (`400`, `409` for a taken username), then e-mails a 6 digit code and answers `202`: no account exists yet and nothing but the address and code is stored. An address that already has an account gets the same `202`, so the endpoint doesn't reveal which addresses have accounts. `POST /auth/register/verify` with `{"email", "code", "username", "password"}` checks the username and password again, then creates the account and logs in (`201` with the `__Host-VB-AUTH` cookie), or answers `409` when the address already has one; only whoever confirms the code sets the password. Disposable addresses and domains that can't receive mail get `400`. See [email-setup](./docs/email-setup.md#registration).
- Usernames are stored with whitespace trimmed from both ends and otherwise as given (case and inner spaces are kept), and unique by the `en` strength 2 collation (`usernameCollation` in `src/database/users.ts`). After trimming they are at most 16 UTF-16 code units (most emoji take 2, so two `👨‍👩‍👧` fill it) and have at least 2 code points that aren't combining marks (`e` + U+0301 is too short). These get `400`: control, format, private-use, surrogate and unassigned code points (e.g. U+0007, U+200B, U+2060, a zero-width non-joiner, a tag character), other default-ignorable characters (e.g. U+3164), U+2800, characters the `en` collation ignores (e.g. U+0591, U+0640) and whitespace inside other than a space (e.g. a tab, line break or non-breaking space). The emoji presentation selectors U+FE0E and U+FE0F are allowed directly after an emoji (`❤️`) and don't count toward the 2. A zero-width joiner (U+200D) is allowed between emoji (`👨‍👩‍👧`, `🏳️‍🌈`, `👨🏽‍🦰`): it must come right after a pictographic character, U+FE0F or a skin tone modifier and right before a pictographic character, so a leading, trailing or doubled one and one between letters or digits (`a`U+200D`b`, `1`U+200D`2`) still get `400`. Every joiner counts toward the 16 and the minimum of 2, and the collation ignores them, so `👨‍👩‍👧x` and `👨👩👧x` are the same name. The subdivision flags 🏴󠁧󠁢󠁥󠁮󠁧󠁿 🏴󠁧󠁢󠁳󠁣󠁴󠁿 🏴󠁧󠁢󠁷󠁬󠁳󠁿 are allowed: a black flag (U+1F3F4) directly followed by a run of 3 to 5 tag characters (U+E0030–U+E0039 and U+E0061–U+E007A, the digits and lowercase letters of the subdivision code) and the cancel tag U+E007F. The same characters anywhere else (a stray tag, a run without the cancel tag or after anything but the black flag, a second cancel tag, a shorter, longer or uppercase run) still get `400`, and the cap of 5 keeps a name from hiding more invisible characters than the longest code needs. A flag with a 5 tag run takes 14 of the 16 UTF-16 code units (a presentation selector U+FE0F after its cancel tag is allowed like after any emoji and takes one more), doesn't count toward the minimum of 2 (a lone flag is too short), and the collation ignores its tags, so the three flags and the plain black flag are the same name: once 🏴󠁧󠁢󠁥󠁮󠁧󠁿`x` exists, 🏴󠁧󠁢󠁷󠁬󠁳󠁿`x` and `🏴x` get `409`. The `400` for invalid characters tells the user to type the name again by hand if it was pasted, since a pasted space can be a no-break space. Once `Taken` exists, these count as the same name: another case (`taken`), fullwidth letters (`Ｔaken`) and whitespace at either end. Accents and inner spaces stay distinct: `Takén` is free, and so is `Ta ken`. `POST /auth/register`, `POST /auth/register/verify`, `PATCH /users/:id` and `PATCH /admin/users/:id` answer `409` to a taken name, GitHub sign-up picks a free name by the same rule, and `GET /auth/username-available?username=…` answers `200 {"available": true|false}` by the same rule, so a form can check while it is typed, and `400` to a name these rules refuse. Waiting registrations don't hold a name: it is only taken once an account has it, so `POST /auth/register/verify` answers `409` to a name taken meanwhile and the code still works with another one. There is deliberately no e-mail variant: it would reveal which addresses have accounts.
- Passwords are 8 to 128 characters, checked whenever a password is set, by `POST /auth/register`, `POST /auth/register/verify`, `POST /user/password` and `PATCH /user/password` (`passwordLengthError` in `src/helpers/index.ts`); anything else answers `400`. Accounts with a shorter password from before these rules can still log in.
- Passwords are stored as salted scrypt hashes (N=16384, r=8, p=5, 64 byte key) of their HMAC-SHA256 with `CRYPTO_SECRET_KEY`, so a database dump alone isn't enough to guess them, as `scrypt$<N>$<r>$<p>$<hex>`, and checked in constant time (`hashPassword` and `verifyPassword` in `src/helpers/password.ts`). Only hashes with these parameters are accepted, so a tampered hash can't make a check run for long. Hashes from before were a plain HMAC-SHA256: migration `007-wrap-legacy-password-hashes` replaced each one that had a salt with the scrypt hash of that HMAC under the same salt, which is the hash the same password gets (`wrapLegacyPasswordHash`, see the [migration history](docs/migrations.md#history)). The ones left still log in, and the account's next successful login replaces one with a scrypt hash. If the scrypt parameters ever change, the dummy hash that failed logins check against (`verifyLoginPassword`) should keep the parameters existing accounts still carry until they upgrade, so a failed login takes as long as theirs.
- Hashing runs on libuv's thread pool and takes all but two of its threads at most, so a burst of logins can't hold up file and DNS work. Waiting hashes take turns by client IP (an IPv6 client counts as its /56, as for the per-client-IP limits below), so a burst from one client, even of failed logins for unknown addresses, doesn't hold up other clients' logins. The image sets `UV_THREADPOOL_SIZE=8` (6 for hashing); without it the pool has 4 threads (2 for hashing).
- `POST /auth/login` with `{"email", "password"}` answers `200` with the `__Host-VB-AUTH` cookie, `400` when a field is missing, empty (an e-mail of only whitespace too) or isn't a string, and the same `403` "Incorrect e-mail address or password. If you signed up with GitHub, log in with GitHub." for an unknown address, a wrong password, an account without a password (made with GitHub), an account deleted while the login ran, a password reset or change that lands while it runs and MFA turned off or reset meanwhile, so it doesn't reveal which addresses have accounts. Accounts without a password deliberately get no message of their own, since it would reveal that a GitHub account uses the address: the one message points to GitHub login for everyone. Every failed login, including an account that still has an older HMAC hash, runs one scrypt check, against a dummy hash computed at startup when there is no scrypt hash to check (`verifyLoginPassword` in `src/helpers/password.ts`), so they take about as long.
- Logging in (`POST /auth/login`, `POST /auth/register/verify` or GitHub) sets the `__Host-VB-AUTH` cookie for 7 days (`Path=/`, `Secure`, `HttpOnly`, no `Domain`, so it only reaches the API's own host and no other `*.vb2007.hu` host can read or plant it; over plain http, logging in only works on `http://localhost` or `http://127.0.0.1` in browsers that treat those as secure), and the session expires on the server at the same time (`SESSION_MAX_AGE_MS` in `src/constants/limits.ts`); an expired or unknown token gets `403`. Only the token's sha256 is stored (`authentication.sessionToken`, next to `authentication.sessionExpiresAt`), so a database leak hands out no working sessions. An account has one session at a time: a new login logs out its other devices, and `POST /auth/logout` ends it.
- `PATCH /user/password` with `{"currentPassword": "…", "newPassword": "…"}` changes the logged-in user's password. An optional `"revokeApiKeys": true` also deletes every [API key](./docs/api-keys.md) of the account in the same write. It answers `400` when a password is missing or isn't a string, `revokeApiKeys` isn't a boolean or the new password breaks the rules, `403` when the current password is wrong or the session ends or the password changes (a password reset, say) while the request runs, and `409` when the account has no password (made with GitHub): set one with `POST /user/password` first. On success it starts a new session: the old `__Host-VB-AUTH` cookie stops working and the response sets a fresh one, and any password reset code or link mailed before stops working, as does a waiting e-mail change (`GET /user` shows `pendingEmail: null` again). A linked GitHub account stays linked.
- `PATCH /user/email` mails a code to the new address and only switches to it after `POST /user/email/confirm` with `{"code"}`; until then `GET /user` shows it as `pendingEmail`, which goes back to `null` when the code expires or its 5 tries are used up. Another account's address and `SUPERUSER_EMAIL` get the same `202` and code, and only `POST /user/email/confirm` refuses them (`409`, or `403` for `SUPERUSER_EMAIL`). See [email-setup](./docs/email-setup.md#e-mail-change).
- A forgotten password is reset by e-mail: `POST /auth/password-reset` with `{"email"}` always answers the same `200` (or `429` over the codes sent per client IP; over the daily mail limit or its share it mails nothing, still with `200`) and mails a code and a link if an account uses the address; `POST /auth/password-reset/confirm` with `{"email", "code", "newPassword"}` sets the password, ends every session, drops a waiting e-mail change, deletes the account's [API keys](./docs/api-keys.md) and mails the account a notice. `POST /auth/password-reset/confirm-link` with `{"token", "newPassword"}` does the same with the token from the link. See [email-setup](./docs/email-setup.md#password-reset).
- `POST /user/password` sets a password on an account made with GitHub after a GitHub login or relink in the last 10 minutes from this session (else `403`), starts a new session the same way and voids any password reset code or link mailed before. See [github-oauth-setup](./docs/github-oauth-setup.md#endpoints).
- `DELETE /user` deletes the logged-in user's account with everything it owns: pastes, short URLs, uploads and their files. Accounts with a password confirm it with `{"password": "…"}`, accounts without one (made with GitHub) with `{"username": "<own username>"}` after a GitHub login or relink in the last 10 minutes from this session. It answers `400` when that field is missing, empty or isn't a string, and `403` when the password is wrong, the username isn't the account's own or the GitHub confirmation is missing or expired, or when the session ends or the password changes (a password reset, say) while the request runs (log in or relink and retry; these refusals delete nothing). See [github-oauth-setup](./docs/github-oauth-setup.md#endpoints). On success it ends the session and clears the `__Host-VB-AUTH` cookie.
- Logins can ask for a second step (MFA): with e-mail MFA (`PUT /user/mfa/email`) or TOTP (`POST /user/mfa/totp`) turned on, `POST /auth/login` and the GitHub login start no session, and the login finishes with a code or link mailed to the account, a code from an authenticator app, or with one of the account's single-use recovery codes. An account with a passkey can finish with it instead. Accounts without MFA log in as before. See [mfa](./docs/mfa.md).
- Passkeys: `POST /user/passkeys/options` then `POST /user/passkeys` add one (up to 10, confirmed with the password, or a GitHub login or relink in the last 10 minutes from this session on an account without one), `GET /user/passkeys` lists them, and `PATCH` and `DELETE /user/passkeys/:id` rename and delete one (deleting is confirmed the same way; both confirmations count as password checks of the per-account group below). `POST /auth/passkey/options` then `POST /auth/passkey` log in with one, without an e-mail address, and skip MFA. With another MFA method on, a passkey can also pass the second step of a password or GitHub login. The RP ID and origin come from `BASE_SITE_URL`. See [passkeys](./docs/passkeys.md).
- API keys: `GET /user/api-keys` lists them, `POST /user/api-keys` creates one (up to 10, with scopes and an expiry of 1 to 365 days or none, confirmed like adding a passkey) and shows its `vbk_` token once, `POST /user/api-keys/:id/rotate` gives it a new token and `DELETE /user/api-keys/:id` deletes it. Only the superuser's keys can have admin scopes. A password reset, a suspension and an admin MFA reset delete them. A request sends the key as `Authorization: Bearer vbk_…` and reaches only the account, paste, short URL, upload and admin routes its scopes allow, never the account security routes or the key management itself; rejected keys answer `401` and count 100 per client IP per 15 minutes. See [api-keys](./docs/api-keys.md).
- Failed password checks are rate-limited per 15 minutes (`src/middlewares/rateLimit.ts`, with the numbers in `src/constants/limits.ts`): `POST /auth/login` allows 10 per e-mail address from one client IP and 100 per e-mail address from all IPs together, `PATCH /user/password`, `PATCH /user/email`, `DELETE /user`, `POST /auth/github/link`, `DELETE /auth/github/link`, `PUT /user/mfa/email`, `DELETE /user/mfa/email`, `POST /user/mfa/totp`, `DELETE /user/mfa/totp`, `POST /user/passkeys/options`, `DELETE /user/passkeys/:id`, `POST /user/mfa/recovery-codes`, `POST /user/api-keys` and `POST /user/api-keys/:id/rotate` together 10 per account, and each of the two groups 100 per client IP. An IPv6 client counts as its /48 for the 10 per address and IP, and as its /56 for the 100 per client IP. Failures from other IPs only lock the owner out once they reach the 100 per address, and not on a device that logged in before: a successful `POST /auth/login` sets an `HttpOnly` `VB-DEVICE` cookie for `/auth/login`, valid for 30 days and signed for that account, its password and e-mail address, and a login sending it for the same address counts against that cookie's own 100 per address instead of the shared one (the 10 per address and IP and the 100 per client IP still apply). It stops working when the account's address or password changes (including a password reset) or the account is deleted, until the next login. Only `403` and `404` answers count, so successful requests, `400`s and `409`s don't, and on the fourteen routes of the per-account group only a wrong password (or a wrong username on `DELETE /user`) counts, not their other `403`s and `404`s (lost session, GitHub not linked or not confirmed recently, the superuser's e-mail), except that a request whose connection closes before its answer (for example because a malformed request pipelined behind it makes the API drop the connection) counts as a failure whatever its result. Over a limit the endpoint answers `429` with a JSON `error` and `retryAfter` (seconds), plus a `Retry-After` header that is exposed to the CORS origins, even for the right password, until the window ends. Responses carry `RateLimit` and `RateLimit-Policy` headers (IETF draft 8) for the limits per client IP, per address and IP, and per account, but not for the 100 per address (shared or per device cookie), since its count includes other clients' failures and would show that someone is trying the address. The counters live in memory and reset when the API restarts, or when the superuser clears them with [`DELETE /admin/rate-limits`](./docs/admin-endpoints.md#delete-adminrate-limits). The client IP is the last `X-Forwarded-For` address added by a loopback or private-network proxy (cloudflared, the cdn's nginx), so a client can't pick its own.
- E-mailed codes are limited too: one per address per minute, 10 sent per client IP per hour (every password reset and registration resend request counts, even when nothing is mailed), at most `MAIL_DAILY_LIMIT` (default 250) e-mails a day in total, of which a fifth is kept for mail to existing accounts (registration and its resend answer `503` with `reason: "mailBudget"`, `retryAfter` (seconds until the next UTC midnight) and a `Retry-After` header once the day's count of all mail reaches the other four fifths, the resend for every address alike, and each resend counts as a mail whether or not a code goes out, except to reserved test domains or while SMTP isn't set, as does each password reset request while the count is below that share; password reset codes stop at the limit less a tenth, rounded up), and wrong codes count like failed password checks (10 per address, or per account for `POST /user/email/confirm`, and 100 per IP per 15 minutes, with `RateLimit` headers only for the ones per IP and per account), plus at most 20 wrong codes a day for an account's password reset or e-mail change and for a waiting registration, stored beside the code so resends and restarts don't reset it, though the superuser can with [`DELETE /admin/rate-limits`](./docs/admin-endpoints.md#delete-adminrate-limits) (a capped password reset answers like a wrong code). A checked and rejected code counts, and so does a try on a code that has expired or used up its tries for an account or waiting registration that exists, and for an e-mail change with none waiting. A password reset try counts only when the account has a stored code from the last 24 hours; with none it answers like an unknown address and isn't counted. `POST /auth/password-reset` keeps mailing codes to an address over the wrong-code limits, and the link in its mail isn't gated by them: `POST /auth/password-reset/confirm-link` only allows 100 rejected tokens per client IP (an IPv6 client counts as its /56) per 15 minutes. The one-per-minute cooldown `429` of `POST /auth/register` and `PATCH /user/email` also has `reason: "resendCooldown"`; the limiters' `429`s are just `{ error, retryAfter }`, and a `503` of `POST /auth/register`, `POST /auth/register/resend` or `PATCH /user/email` without a `reason` is a failed send. `PATCH /user/email` answers the same `503` with `reason: "mailBudget"` only once the whole `MAIL_DAILY_LIMIT` is used up. See [email-setup](./docs/email-setup.md#limits).
- `GET /auth/username-available` allows 30 checks per client IP per minute, whatever they answer, since it can list usernames. Over it: `429` with a JSON `error` and `retryAfter` (seconds), plus a `Retry-After` header.

### Short links

- `POST /shortenUrl` with `{"url"}` shortens a URL for the logged-in user (`201`), or answers `200` with the user's existing short link for it. A user can have at most 10,000 short links (`SHORT_URLS_PER_USER_MAX` in `src/constants/limits.ts`), with a session or an API key alike: once they have 10,000, a new URL answers `409` (`An account can have at most 10000 short URLs: delete one first.`), while one the user already shortened still answers `200`.
- `GET /shortenUrls` lists the logged-in user's own short links (`403` when logged out) as `200 {"shortUrls": [{"shortenedUrl", "originalUrl", "addedOn"}], "pagination": {"limit", "page", "total", "pages", "sortBy", "sortOrder"}}`. Optional query parameters: `limit` (1 to 50, default 10), `page` (from 1), `sortBy` (`addedOn` only), `sortOrder` (`desc`, the default, or `asc`) and `q` (up to 100 characters, matched literally and case-insensitively against the code and the target). Any other value answers `400`.
- `GET /shortenUrl/:shortenedUrl` returns the original URL and who added it, and `GET /r/:shortenedUrl` redirects to it.
- `DELETE /shortenUrl/:shortenedUrl` deletes a short link: only its owner or the superuser may (else `403`), and an unknown code answers `404`.

### Admin endpoints

The superuser (`SUPERUSER_EMAIL`) can list, rename, log out and delete users, set their upload quotas, list their uploads, list every upload and short link on the site, see the site totals, check today's mail budget, suspend users, clear rate-limit lockouts for an e-mail address, IP or OAuth client, and list or remove pending registrations. A suspended account loses its session and can't log in again (password or GitHub) until the suspension is lifted, and password reset and registration resends mail it nothing; its pastes, short URLs and uploads stay up. The superuser's own account can't be suspended. See [admin-endpoints](./docs/admin-endpoints.md#patch-adminusersidsuspension).

### ShareX

`GET /sharex/upload.sxcu`, `/sharex/paste.sxcu` and `/sharex/shorten.sxcu` serve ready-made ShareX custom uploaders for `POST /upload`, `POST /paste` and `POST /shortenUrl`, with a `vbk_YOUR_TOKEN` placeholder for an API key's token. They need no login and answer `400` to a `Host` header that isn't a plain host name. See [sharex](./docs/sharex.md).

### First-party app clients

First-party apps like spotdl-web are registered as clients in the database, managed by the superuser through `/admin/oauth-clients` (`OAUTH_CLIENTS` can add read-only static ones), and authenticate with HTTP Basic client credentials. They sign their users in through vb2007.hu with the OAuth 2.0 authorization code flow and PKCE (`GET /oauth/authorize` hands the request to the site's authorize page, which approves it with `POST /oauth/authorize`, and the app's server trades the one-time code for the user's identity and a short-lived access token with `POST /oauth/token`, which `GET /oauth/userinfo` also answers the identity for), so every login method works and the user's vb2007.hu session stays as it is. `POST /oauth/accounts/status` tells such an app whether its users' accounts exist and their username, superuser flag and suspension, for up to 200 e-mail addresses or account ids at once. Users can give their API keys a client's app scopes (`<client>:<scope>`, e.g. `spotdl:submit`), which allow nothing on this API, and `POST /oauth/introspect` lets that client check such a key. See [oauth](./docs/oauth.md).

### API docs

`GET /docs` shows the API reference (Scalar, from the OpenAPI 3.1 spec at `GET /docs/openapi.json`). `GET /docs/admin` and `GET /docs/admin/openapi.json` add the admin endpoints and only answer the superuser's session. The spec is written in `src/docs/`, one file per router in `src/docs/paths/`, and `src/tests/docs.test.ts` checks that it covers every route.

### Unknown routes

A route that doesn't exist answers `404` with a JSON `error`. Only a browser navigation (a request that prefers `text/html` over JSON) is redirected with `302` to the site's `/apierror?url=<path>` page instead.

## Setting up the application

### General setup

**A MongoDB database is required for running the application:**

- [OFFICIAL DOCUMENTATION](https://www.mongodb.com/docs/manual/installation/)
- [MongoDB on a Debian Linux server](./docs/db/mongodb-deb13-setup.md)
- (Was an edge case for me in the past) [MongoDB 4.4 on Raspberry Pi 4 with Debian 13](./docs/db/mongodb-pi4-deb13-setup.md)

1. Clone the repository.
2. Based on the use-case, follow either the [Dev Setup](./docs/dev-setup.md) guide or the [Docker](#docker) section below.

The old systemd-based production setup is kept in [archive/](./archive/README.md) for reference only.

## Docker

The API ships as a compose stack with two services: `api` (the built app, `ghcr.io/vb2007/vb2007.hu-api`) and `cloudflared` (a Cloudflare Tunnel, since the server has a dynamic public IP). The API is also published on `127.0.0.1:3000`, only on the host's loopback, for the cdn's nginx.

MongoDB isn't part of the stack: `DB_CONNECTION_STRING` points at the existing database. The `/healthz` endpoint answers `200` while the database answers a one-document read and `503` otherwise; the container healthcheck uses it. While the database is unreachable, at startup or later, the API stays up: queries give up after 2 s (`serverSelectionTimeoutMS`, unless `DB_CONNECTION_STRING` sets its own), so `/healthz` answers `503` and other routes `500`. Before the Prisma switch, Mongoose crashed the API 30 s after a failed first connection.

### Running the stack by hand (Debian)

The server is normally deployed automatically (see [Releases & deployment](#releases--deployment)); this is the manual route, e.g. for a second machine or local testing.

1. Install Docker Engine and the Compose plugin from [Docker's apt repository](https://docs.docker.com/engine/install/debian/).
2. In the Cloudflare dashboard go to **Zero Trust → Networks → Tunnels**, create a tunnel (type *Cloudflared*) and copy its token (the long string after `--token` in the install command).
3. On that tunnel add a **public hostname** (e.g. `api.vb2007.hu`) with service type `HTTP` and URL `api:3000`.
4. Configure the stack:

   ```sh
   git clone https://github.com/vb2007/vb2007.hu-api.git && cd vb2007.hu-api
   cp .env.example .env
   # edit .env, see docs/dotenv-setup.md (TUNNEL_TOKEN and UPLOADS_DIR are the Docker-only ones)
   mkdir -p uploads
   ```

   `.env.example` holds the dev database's URL: set `DB_CONNECTION_STRING` to the production one (see [mongodb-deb13-setup](./docs/db/mongodb-deb13-setup.md#7-creating-a-connection-string)). The container runs as uid `1000`, so the uploads folder (`UPLOADS_DIR`, `./uploads` by default) must be writable by it. `APP_IP`, `APP_PORT`, `UPLOAD_DISK_DIRECTORY` and `NODE_ENV` (`production`) are set by `compose.yaml`, which also blanks `TUNNEL_TOKEN` in the API container, so only cloudflared gets it.

5. Start it:

   ```sh
   docker compose up -d --build
   ```

### Day to day

```sh
docker compose ps                  # api should be "healthy"
docker compose logs -f cloudflared # look for "Registered tunnel connection"
git pull && docker compose up -d --build   # deploy an update
docker compose down                # stop and remove the containers
```

Compose refuses to start if `TUNNEL_TOKEN` is missing. `.env` is gitignored: keep the secrets out of version control.

On `SIGTERM` (`docker compose down`/`stop`, a deploy's restart) or `SIGINT`, the API stops accepting connections, closes the ones not serving a request (except those still lingering after an early error answer to a body that hadn't fully arrived, which close when their linger ends, within 5 s), lets in-flight requests and the work done after a response (password reset and registration code mails, failed reset code counts) finish, closes the database connection and exits with `0`. If that takes over 8 s (within Docker's default 10 s grace period) or a second signal comes, it exits with `1`. A mail still sending at that point is cut off (the SMTP timeouts are 10 s to connect and 20 s per socket): its new password reset or registration code is already stored, so the previous code no longer works and the new one never arrives, and the user has to request another.

An upload streams to `<UPLOAD_DISK_DIRECTORY>/<userId>/<uploadId>~partial` and is renamed to `<uploadId><ext>` once its type is checked, just before its record is saved. If the API exits while an upload is still streaming or waiting for its record (the 8 s limit, a second signal or a crash), that upload's file is removed on the way out and logged as `Removed in-flight upload <path>`. That includes an upload answered early with a `413` or `400`: it stays tracked until its file is removed, not just until the answer is sent. A few cases slip past that: an exit that skips it (`SIGKILL`, running out of memory, a power cut), and an exit in the short gap after a request stops being tracked but before its file is gone (a rejected upload that is still being rolled back). A sweep at startup and then every hour covers what's left as `~partial` files. It removes `<uploadId>~partial` files in `<userId>` folders that haven't been written to for over an hour, logs each one (`Removed partial upload <path>`), logs a file or folder it can't handle and goes on, and never asks the database. Nothing else is touched: no other names, no folders, and not the old `<username>` layout that [migration 001](./docs/migrations.md#history) moved away from. Files left by an exit before this existed, and an upload rolled back after its rename, are named like completed uploads, so the sweep leaves them; remove those by hand.

### Chunked uploads

`POST /upload/chunked`, `HEAD`, `PATCH` and `DELETE /upload/chunked/<id>` speak the core, creation and termination parts of [tus 1.0.0](https://tus.io/protocols/resumable-upload), so tus clients (tus-js-client, Uppy) can send a file in chunks that each stay under Cloudflare's 100 MB request limit (`CHUNKED_UPLOAD_CHUNK_MAX_BYTES` in `src/constants/limits.ts` caps a chunk at 64 MB; 32 MB or less is advisable). The file's name and visibility go in `Upload-Metadata`. The route table and every answer are in the [API docs](#api-docs) (`/docs`).

A session is `<UPLOAD_DISK_DIRECTORY>/<userId>/<uploadId>~chunked` plus an `<uploadId>~chunked.json` with its name, visibility and length. The offset is the data file's size, so it is right after a dropped connection or a restart. Unlike a `~partial` file, a session is not removed on exit: the hourly sweep removes `~chunked` files and their `.json` that weren't written to for a day (`CHUNKED_UPLOAD_MIN_AGE_MS`). An account can have 5 unfinished sessions (`CHUNKED_UPLOADS_PER_ACCOUNT`). The last chunk goes through the same quota, type and record steps as `POST /upload`, and a user's deletion removes their sessions with their folder.

## Releases & deployment

`.github/workflows/release.yml` runs on every push to `main` (a merged PR) on the self-hosted runners labelled `host`, which live on the production host. It can also be started from the Actions tab, but only on `main`: nothing is built, released or deployed from `dev` or any other branch.

| Job | What it does |
|---|---|
| Determine version | `.github/scripts/next-version.mjs` picks the version (see below) |
| Build & push image | Builds the Docker image and pushes `ghcr.io/vb2007/vb2007.hu-api` as `<version>`, `sha-<commit>` and `latest` |
| Cut release | New versions only: tags `v<version>` and publishes a GitHub release |
| Deploy | Pulls the image by the digest it just pushed (`IMAGE_REF=ghcr.io/vb2007/vb2007.hu-api@<digest>`), runs pending [migrations](#migrations) and restarts the stack on the host, then smoke-tests the public API |

Deploys run one at a time, and only after the release exists. A failing job stops the pipeline before anything is replaced.

### Versions

- By default every merge to `main` bumps the **patch** of the latest `v*` tag (`v1.4.0` → `v1.4.1`).
- For a **minor or major** release, raise `version` in `package.json` in the PR. A version newer than the latest tag is released as is.
- Re-running the workflow on a commit that is already tagged makes no new release; it just redeploys.

Each release has auto-generated notes, the image digest, the test summary of the merged PR's unit test run (when it can be found), and these assets: a `compose.yaml` pinned to that version, `images.json`, `api-dist-<version>.tar.gz` (the built app, taken from the pushed image) and the HTML/ODS test reports.

### Self-hosted runners

| Label | Where | Runs |
|---|---|---|
| `host` | Production host | Only `release.yml` and `dev-to-main-pr.yml` |
| `ci` | Separate CI server | PR checks: `unit-tests.yml` and `docker-build.yml` |

PR workflows run untrusted code, so they must never use `host`: pin every new one to `[self-hosted, ci]`.

A PR can change its own workflow's `runs-on`, so that pin alone doesn't keep it off `host`. The `host` runner therefore runs [`.github/runner/host-job-guard.sh`](./.github/runner/host-job-guard.sh) as its job-started hook, which refuses any job that isn't a `push` or `workflow_dispatch` on `main` or `dev` of this repo. A failing hook alone isn't enough, since the job's `always()`, `failure()` and `!cancelled()` steps still run after it ([actions/runner#2811](https://github.com/actions/runner/issues/2811)), so the guard SIGKILLs the job's `Runner.Worker` and the job fails before any step runs. That kill also drops the job log, so a refused job just shows "Set up runner" never finishing; the reason is in `journalctl -t host-job-guard` on the host.

The guard only stops a PR job once it reaches `host`. As a second layer, `src/tests/workflows.test.ts` catches a wrong pin in the PR itself: it fails when a workflow triggered by any `pull_request*` event runs a job anywhere but `[self-hosted, ci]`, so the PR's checks say why instead of showing "Set up runner" never finishing. A wrong pin on the `test` job of `unit-tests.yml`, which runs that check, still shows only the guard's refusal. The PR can edit the test too, so it only catches mistakes. Limiting `host` to the `main` workflows with a runner group would need an organization.

Install the guard on the production host, outside the runner directory and not writable by the runner user. Run this from a checkout of `dev`; it is safe to run again. A new script takes effect on the next job, and only a changed `.env` needs the runner restart:

```bash
sudo install -D -o root -g root -m 0755 .github/runner/host-job-guard.sh /usr/local/lib/github-runner/host-job-guard.sh
env=/home/vb2007/gh-actionrunners/vb2007hu-api/.env
grep -q '^ACTIONS_RUNNER_HOOK_JOB_STARTED=' "$env" || echo 'ACTIONS_RUNNER_HOOK_JOB_STARTED=/usr/local/lib/github-runner/host-job-guard.sh' >> "$env"
sudo systemctl restart actions.runner.vb2007-vb2007.hu-api.vbServer.service
```

To roll back, delete the `ACTIONS_RUNNER_HOOK_JOB_STARTED=` line from that `.env` and restart the same unit.

Fork PRs must also keep needing approval: Settings → Actions → General → "Require approval for all external contributors" (`all_external_contributors`).

Every runner is a systemd service (`sudo ./svc.sh install`). To restart them when they crash, add a drop-in that covers every `actions.runner.vb2007-*` unit, then run `sudo systemctl daemon-reload`:

```ini
# /etc/systemd/system/actions.runner.vb2007-.service.d/restart.conf
[Service]
Restart=on-failure
RestartSec=30
```

The `ci` runner user needs Docker access, `ss`, `curl` and `openssl`, and has to reach the database in the `CI_DB_CONNECTION_STRING` secret (see [mongodb-deb13-setup](./docs/db/mongodb-deb13-setup.md#9-ci-database--user)).

### One-time host setup

The `host` runner needs Docker access, `curl`, `gh` and the deploy directory, `/home/vb2007/prod/vb2007.hu-api`, holding the `.env` file (see [dotenv-setup](./docs/dotenv-setup.md), including `TUNNEL_TOKEN`). The workflow copies `compose.yaml` there on every deploy and never touches `.env`.

1. Stop the old systemd service, so port `3000` is free: `sudo systemctl disable --now vb2007hu-api.service`
2. Create the tunnel and its public hostname (`api.vb2007.hu` → `http://api:3000`, see [Docker](#docker)), and add `TUNNEL_TOKEN` to `.env`.
3. Point `UPLOADS_DIR` in `.env` at the uploads folder (`/mnt/raid1/cdn/useruploads`) and make it writable by uid `1000`.
4. Set up the cdn's nginx, which serves the uploads, see [cdn-setup](./docs/cdn-setup.md).
5. Optionally enable GitHub login: create the OAuth App and add the `GITHUB_*` variables to `.env`, see [github-oauth-setup](./docs/github-oauth-setup.md).

Optional repository variable (Settings → Secrets and variables → Actions → Variables):

| Variable | Used for | Default |
|---|---|---|
| `API_URL` | Public URL the deploy smoke-tests (`<API_URL>/healthz`); skipped when unset | none |

To roll back, re-run the workflow on an older commit's run, or on the host run `IMAGE_TAG=<version> docker compose up -d --no-build` in `/home/vb2007/prod/vb2007.hu-api`. To pin the exact image, set `IMAGE_REF=ghcr.io/vb2007/vb2007.hu-api@<digest>` instead, with the digest from the release notes or `images.json`; it takes precedence over `IMAGE_TAG`.

### Migrations

The deploy runs pending database migrations with the new image before restarting the stack. If one fails, the deploy stops and the previous version keeps running. They also create the indexes, which the API doesn't do when it starts. See [migrations](./docs/migrations.md) for adding one and running them by hand.

## CI

| Workflow | Runs on | What it checks |
|---|---|---|
| `unit-tests.yml` | PRs into `main` or `dev`, on the `ci` runners | Jest + supertest against a running API; publishes HTML/ODS/Markdown reports via `.github/scripts/junit-report.mjs`. Each job gets its own port and test data, and a ci host lock runs one job's API and Jest at a time. After the main run, it runs `src/tests/github.test.ts` again with GitHub login off |
| `docker-build.yml` | PRs into `main` or `dev`, on the `ci` runners | Builds the Docker image (never pushed) |

## Opening the dev → main PR

`.github/workflows/dev-to-main-pr.yml` is started by hand from the Actions tab ("Run workflow"). It opens a PR from `dev` to `main` titled `Merge dev To main`, assigned to the owner and labeled `production`, whose description lists every PR merged into `dev` that `main` doesn't have yet, stacked PRs included, with the issues each one closes (`.github/scripts/dev-to-main-body.mjs` reads them from GitHub's linked issues, so both `Resolves: #<issue>` lines and issues linked in the sidebar count). Merging that PR closes those issues. If `package.json`'s version on `dev` still equals `main`'s, it comments on the PR and warns that merging releases a patch version (`.github/scripts/version-bump-warning.mjs`), so bump it on `dev` first for a minor or major release. It does nothing if there's nothing new. While the PR is open, every push to `dev` (and a manual run) rewrites its description, so PRs merged after it was opened show up too; a push never opens the PR. Each refresh also adds the `production` label again if it's missing, and checks the version again: the warning comment is updated rather than repeated, and deleted once the version is bumped on `dev`, whether by a PR or a direct push.

The workflow only shows up in the Actions tab once it is on `main`. A PR opened with the default `GITHUB_TOKEN` doesn't trigger the PR checks; to get them, add a `PR_TOKEN` secret (a fine-grained PAT for this repo with Pull requests: read/write and Contents: read), which the workflow prefers. Without `PR_TOKEN`, the repo setting "Allow GitHub Actions to create and approve pull requests" (Settings → Actions → General) must be on. If neither is in place, the run fails with "GitHub Actions is not permitted to create or approve pull requests" and an error naming both fixes.
