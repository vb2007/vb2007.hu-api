# Running the application for development

## Config variables in .env

Refer to [dotenv-setup](./dotenv-setup.md).

Point `DB_CONNECTION_STRING` at the `vb2007hu-dev` database (URL shape in [dotenv-setup](./dotenv-setup.md#required-variables)), never at production, which only the deploy uses. Ask the owner for the dev database's host and password; [mongodb-deb13-setup](./db/mongodb-deb13-setup.md#8-dev-database--user) shows how it's created.

The API creates no indexes when it starts: the migrations do. After a pull that adds one, apply them to `vb2007hu-dev` (see [migrations](./migrations.md#the-dev-database)).

## Installing dependencies and modifying the code

After setting up the `.env` file, install the application's dependencies:

```shell
yarn install --frozen-lockfile
```

Start the application with:

```shell
yarn start
```

## Running the unit tests

The tests run against a running API that uses the same `.env`, so set `SUPERUSER_EMAIL` to a test address (e.g. `superuser@local.vb2007.test`, see [dotenv-setup](./dotenv-setup.md#unit-test-variables)) and restart the API after changing it. Then, with the API running:

```shell
yarn test
```

- Start the API with `UV_THREADPOOL_SIZE=8`, like the image and CI do (e.g. `yarn build && UV_THREADPOOL_SIZE=8 node dist/index.js`), so password hashing gets 6 threads instead of 2.

- Every run creates its own users with e-mails at or under `<TEST_RUN_ID>.vb2007.test`, plus its own superuser, and deletes them with everything they own (pastes, short URLs, uploads and their files) when it finishes. Test data older than a day, left by runs that were killed, is removed at the start of the next run: test users (by `createdAt`, or their `_id` timestamp when it's missing), other runs' per-run collections (`<collection>-test-<creation time in hex seconds>-<TEST_RUN_ID>`, made by `src/tests/migrations.test.ts`) created over a day ago, and other runs' `test-<TEST_RUN_ID>-*` records in `migrations` applied over a day ago.
- Test files run in parallel Jest workers, and several runs can share a database at once as long as each has its own API and `SUPERUSER_EMAIL` (CI gives every job its own port and run ID).
- The tests expect no default upload quota or file size limit stored in the test database's `settings` collection (they come from `UPLOAD_USER_QUOTA_MB` and `UPLOAD_MAX_FILESIZE`) and reset them to `null` through `PATCH /admin/settings`, so don't store either on `vb2007hu-dev`.
- When writing tests, create the users and data a test needs with the helpers in `src/tests/helpers/testUsers.ts` (`createTestUser()`) and use `TestData.superuser.cookie` for superuser requests. Never log in or out as the superuser, and don't give it content of its own.
- Failed logins and password checks count against a per-IP [rate limit](../README.md#account-rules) that every test from `localhost` shares for 15 minutes, or until the API restarts. A test that fails them on purpose more than once or twice sends its own `X-Forwarded-For` address (trusted from loopback), like `src/tests/rateLimit.test.ts`, so repeated runs against one API stay under the limit.
- Without the [`GITHUB_*` variables](./dotenv-setup.md#github-login-variables), the tests that need GitHub login configured are skipped and the others still run. Placeholder values like CI's (see `.github/workflows/unit-tests.yml`) are enough to run them, but the API has to run with the same values, so restart it after changing them (otherwise those tests fail, or skip silently).
- Without `OAUTH_TEST_CLIENT_SECRET` and the test clients in `OAUTH_CLIENTS` (see [dotenv-setup](./dotenv-setup.md#unit-test-variables)), the OAuth route tests in `src/tests/oauth.test.ts` and `src/tests/oauthAuthorize.test.ts` are skipped. To run them, make a secret and its hash like [oauth](./oauth.md#static-clients-oauth_clients) shows and list `ci-app`, `ci-other` and `ci-limits` with that hash, like `.github/workflows/unit-tests.yml` does, then restart the API. They must stay env clients: don't let `014-oauth-clients` store them (see [the dev database](./migrations.md#the-dev-database)). The admin OAuth client tests in `src/tests/adminOauthClients.test.ts` store their own clients and run without them, apart from the env client checks.
- The tests of the answers without GitHub login configured, in `src/tests/github.test.ts`, only run while it's off, so with no `GITHUB_*` values in `.env` a plain `yarn test` runs them. CI runs that file a second time with GitHub login off. To do the same with GitHub login configured in `.env`, empty `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` for both the API and Jest (login needs all three `GITHUB_*` variables, and variables already set win over `.env`):

  ```shell
  GITHUB_CLIENT_ID= GITHUB_CLIENT_SECRET= UV_THREADPOOL_SIZE=8 node dist/index.js
  GITHUB_CLIENT_ID= GITHUB_CLIENT_SECRET= yarn test src/tests/github.test.ts
  ```
