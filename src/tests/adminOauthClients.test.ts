import request from "supertest";
import supertest from "supertest";
import { TestData } from "../constants/testData";
import { Responses } from "../constants/responses";
import { db } from "../prisma/db";
import { saveOauthCode } from "../database/oauthCodes";
import { saveOauthAccessToken } from "../database/oauthAccessTokens";
import {
    creatableClientFields,
    editableClientFields,
    hashClientSecret
} from "../helpers/oauthClients";
import { createApiKeyToken } from "../helpers/apiKeys";
import {
    TestUser,
    createTestUser,
    isolatedClientIp,
    randomHex,
    storedAuthentication
} from "./helpers/testUsers";
import { seedKey } from "./helpers/apiKeys";
import { basicAuthorization, describeWithOauthClients } from "./helpers/oauthTests";

type Method = "get" | "post" | "patch" | "delete";

const newClientId = (): string => `test-${TestData.runId}-${randomHex(4)}`;

const asAdmin = (
    method: Method,
    path: string,
    cookie: string = TestData.superuser.cookie
): supertest.Test => request(TestData.apiURL)[method](path).set("Cookie", cookie);

const createClient = async (fields: Record<string, unknown> = {}) => {
    const id: string = newClientId();
    const response: supertest.Response = await asAdmin("post", "/admin/oauth-clients")
        .send({ id, name: "Test app", ...fields })
        .expect(201);

    return { id, secret: response.body.secret as string, response };
};

const listedClients = async (): Promise<Record<string, unknown>[]> =>
    (await asAdmin("get", "/admin/oauth-clients").expect(200)).body.clients;

const statusCheck = (id: string, secret: string, email: string): supertest.Test =>
    request(TestData.apiURL)
        .post("/oauth/accounts/status")
        .set("X-Forwarded-For", isolatedClientIp())
        .set("Authorization", basicAuthorization(id, secret))
        .send({ emails: [email] });

const keyScopesOf = async (userId: string, apiKeyId: string): Promise<string[]> =>
    (await storedAuthentication(userId)).apiKeys.find(({ id }) => id === apiKeyId)?.scopes;

const isoDate: RegExp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

describe("Admin OAuth clients", (): void => {
    let user: TestUser;

    beforeAll(async (): Promise<void> => {
        user = await createTestUser("aoc");
    });

    describe("POST /admin/oauth-clients", (): void => {
        it("should create a client and answer its secret once", async (): Promise<void> => {
            const { id, secret, response } = await createClient({
                redirectUris: ["https://app.example/cb"],
                scopes: ["submit"],
                accountStatus: true
            });

            expect(response.headers["cache-control"]).toBe("no-store");
            expect(secret).toMatch(/^[0-9a-f]{64}$/);
            expect(response.body.client).toEqual({
                id,
                name: "Test app",
                redirectUris: ["https://app.example/cb"],
                scopes: ["submit"],
                accountStatus: true,
                source: "database",
                createdAt: expect.stringMatching(isoDate),
                updatedAt: response.body.client.createdAt
            });
            expect(response.text).not.toContain("secretHash");
            expect((await db.orm.oauthclients.where({ id }).first()).secretHash).toBe(
                hashClientSecret(secret)
            );
            expect(await listedClients()).toContainEqual(response.body.client);
            expect(
                (await statusCheck(id, secret, user.email).expect(200)).body.accounts[0]
            ).toMatchObject({ email: user.email, exists: true, id: user.id });

            await asAdmin("delete", `/admin/oauth-clients/${id}`).expect(200);
        });

        it("should default the lists to empty and accountStatus to false", async (): Promise<void> => {
            const { id, secret, response } = await createClient();

            expect(response.body.client).toMatchObject({
                redirectUris: [],
                scopes: [],
                accountStatus: false
            });
            expect((await statusCheck(id, secret, user.email)).status).toBe(403);

            await asAdmin("delete", `/admin/oauth-clients/${id}`).expect(200);
        });

        it.each([
            ["a missing id", { id: undefined }, Responses.OAuthClients.invalidId],
            ["an id with capitals", { id: "Test-App" }, Responses.OAuthClients.invalidId],
            [
                "an API key scope prefix as id",
                { id: "pastes" },
                Responses.OAuthClients.reservedId("pastes")
            ],
            ["a blank name", { name: " " }, Responses.OAuthClients.invalidName],
            [
                "a plain http redirect URI",
                { redirectUris: ["http://app.example/cb"] },
                Responses.OAuthClients.invalidRedirectUris
            ],
            ["the same scope twice", { scopes: ["a", "a"] }, Responses.OAuthClients.invalidScopes],
            ["scopes that aren't a list", { scopes: null }, Responses.OAuthClients.invalidScopes],
            [
                "an accountStatus that isn't a boolean",
                { accountStatus: "yes" },
                Responses.OAuthClients.invalidAccountStatus
            ],
            [
                "a secretHash",
                { secretHash: "0".repeat(64) },
                Responses.OAuthClients.unknownField("secretHash", creatableClientFields)
            ],
            [
                "a source",
                { source: "env" },
                Responses.OAuthClients.unknownField("source", creatableClientFields)
            ]
        ])(
            "should refuse %s",
            async (_, fields: Record<string, unknown>, error: string): Promise<void> => {
                const id: string = newClientId();
                const response: supertest.Response = await asAdmin("post", "/admin/oauth-clients")
                    .send({ id, name: "Test app", ...fields })
                    .expect(400);

                expect(response.body).toEqual({ error });
                expect(await db.orm.oauthclients.where({ id }).first()).toBeNull();
            }
        );

        it("should refuse an id that is already taken", async (): Promise<void> => {
            const { id } = await createClient();

            const response: supertest.Response = await asAdmin("post", "/admin/oauth-clients")
                .send({ id, name: "Other app" })
                .expect(409);

            expect(response.body).toEqual({ error: Responses.OAuthClients.idTaken });
            expect((await db.orm.oauthclients.where({ id }).first()).name).toBe("Test app");

            await asAdmin("delete", `/admin/oauth-clients/${id}`).expect(200);
        });
    });

    describe("GET /admin/oauth-clients", (): void => {
        it("should list the clients sorted by id", async (): Promise<void> => {
            const [first, second] = await Promise.all([createClient(), createClient()]);
            const ids: string[] = (await listedClients()).map(({ id }) => id as string);

            expect(ids).toEqual(expect.arrayContaining([first.id, second.id]));
            expect(ids).toEqual([...ids].sort());

            await Promise.all(
                [first, second].map(({ id }) =>
                    asAdmin("delete", `/admin/oauth-clients/${id}`).expect(200)
                )
            );
        });
    });

    describe("PATCH /admin/oauth-clients/:id", (): void => {
        it("should change the given fields only", async (): Promise<void> => {
            const { id, response: created } = await createClient({ scopes: ["submit"] });

            const response: supertest.Response = await asAdmin(
                "patch",
                `/admin/oauth-clients/${id}`
            )
                .send({
                    name: "Renamed app",
                    redirectUris: ["http://localhost:5173/cb"],
                    accountStatus: true
                })
                .expect(200);

            expect(response.body).toEqual({
                client: {
                    ...created.body.client,
                    name: "Renamed app",
                    redirectUris: ["http://localhost:5173/cb"],
                    accountStatus: true,
                    updatedAt: expect.stringMatching(isoDate)
                }
            });
            expect(await listedClients()).toContainEqual(response.body.client);

            await asAdmin("delete", `/admin/oauth-clients/${id}`).expect(200);
        });

        it.each([
            ["an empty body", {}, Responses.OAuthClients.noChanges],
            [
                "an id",
                { id: "other-id" },
                Responses.OAuthClients.unknownField("id", editableClientFields)
            ],
            [
                "a secretHash",
                { secretHash: "0".repeat(64) },
                Responses.OAuthClients.unknownField("secretHash", editableClientFields)
            ],
            ["a blank name", { name: "" }, Responses.OAuthClients.invalidName],
            ["an invalid scope", { scopes: ["a:b"] }, Responses.OAuthClients.invalidScopes]
        ])(
            "should refuse %s",
            async (_, body: Record<string, unknown>, error: string): Promise<void> => {
                const { id } = await createClient();

                const response: supertest.Response = await asAdmin(
                    "patch",
                    `/admin/oauth-clients/${id}`
                )
                    .send(body)
                    .expect(400);

                expect(response.body).toEqual({ error });
                expect((await db.orm.oauthclients.where({ id }).first()).name).toBe("Test app");

                await asAdmin("delete", `/admin/oauth-clients/${id}`).expect(200);
            }
        );

        it("should strip removed scopes from API keys", async (): Promise<void> => {
            const { id } = await createClient({ scopes: ["submit", "read"] });
            const key = await seedKey(user.id, ["pastes:read", `${id}:submit`, `${id}:read`]);

            await asAdmin("patch", `/admin/oauth-clients/${id}`)
                .send({ scopes: ["read", "write"] })
                .expect(200);

            expect(await keyScopesOf(user.id, key.id)).toEqual(["pastes:read", `${id}:read`]);

            await asAdmin("delete", `/admin/oauth-clients/${id}`).expect(200);
        });

        it("should answer 404 for an unknown client", async (): Promise<void> => {
            const response: supertest.Response = await asAdmin(
                "patch",
                `/admin/oauth-clients/${newClientId()}`
            )
                .send({ name: "x" })
                .expect(404);

            expect(response.body).toEqual({ error: Responses.OAuth.clientNotFound });
        });
    });

    describe("POST /admin/oauth-clients/:id/secret", (): void => {
        it("should replace the secret at once", async (): Promise<void> => {
            const { id, secret } = await createClient({ accountStatus: true });

            const response: supertest.Response = await asAdmin(
                "post",
                `/admin/oauth-clients/${id}/secret`
            ).expect(200);

            expect(response.headers["cache-control"]).toBe("no-store");
            expect(response.body).toEqual({ secret: expect.stringMatching(/^[0-9a-f]{64}$/) });
            expect(response.body.secret).not.toBe(secret);
            expect((await statusCheck(id, secret, user.email)).status).toBe(401);
            await statusCheck(id, response.body.secret, user.email).expect(200);

            await asAdmin("delete", `/admin/oauth-clients/${id}`).expect(200);
        });

        it("should answer 404 for an unknown client", async (): Promise<void> => {
            const response: supertest.Response = await asAdmin(
                "post",
                `/admin/oauth-clients/${newClientId()}/secret`
            ).expect(404);

            expect(response.body).toEqual({ error: Responses.OAuth.clientNotFound });
        });
    });

    describe("DELETE /admin/oauth-clients/:id", (): void => {
        it("should delete the client with its codes, tokens and key scopes", async (): Promise<void> => {
            const { id, secret } = await createClient({
                scopes: ["submit"],
                accountStatus: true
            });
            const { id: otherId } = await createClient({ scopes: ["submit"] });
            const key = await seedKey(user.id, [
                "pastes:read",
                `${id}:submit`,
                `${id}:removed`,
                `${otherId}:submit`
            ]);
            const codeHash: string = randomHex(32);
            const tokenHash: string = randomHex(32);
            const expiresAt: Date = new Date(Date.now() + 60000);

            await saveOauthCode(codeHash, {
                clientId: id,
                redirectUri: "https://app.example/cb",
                codeChallenge: "c",
                nonce: "n",
                userId: user.id,
                expiresAt
            });
            await saveOauthAccessToken(tokenHash, { clientId: id, userId: user.id, expiresAt });
            const appOnlyKey = await seedKey(user.id, [`${id}:submit`]);

            const response: supertest.Response = await asAdmin(
                "delete",
                `/admin/oauth-clients/${id}`
            ).expect(200);

            expect(response.body).toEqual({ message: Responses.OAuthClients.deletedSuccess });
            expect((await listedClients()).map((client) => client.id)).not.toContain(id);
            expect(await db.orm.oauthclients.where({ id }).first()).toBeNull();
            expect(await db.orm.oauthcodes.where({ id: codeHash }).first()).toBeNull();
            expect(await db.orm.oauthaccesstokens.where({ id: tokenHash }).first()).toBeNull();
            expect(await keyScopesOf(user.id, key.id)).toEqual([
                "pastes:read",
                `${otherId}:submit`
            ]);
            expect(
                (
                    await request(TestData.apiURL)
                        .get("/user/api-keys")
                        .set("Cookie", user.cookie)
                        .expect(200)
                ).body.apiKeys
            ).toContainEqual(expect.objectContaining({ id: appOnlyKey.id, scopes: [] }));
            expect((await statusCheck(id, secret, user.email)).status).toBe(401);

            const again: supertest.Response = await asAdmin(
                "delete",
                `/admin/oauth-clients/${id}`
            ).expect(404);

            expect(again.body).toEqual({ error: Responses.OAuth.clientNotFound });

            await asAdmin("delete", `/admin/oauth-clients/${otherId}`).expect(200);
        });
    });

    describe("access", (): void => {
        const routes: [Method, string][] = [
            ["get", "/admin/oauth-clients"],
            ["post", "/admin/oauth-clients"],
            ["patch", "/admin/oauth-clients/x"],
            ["post", "/admin/oauth-clients/x/secret"],
            ["delete", "/admin/oauth-clients/x"]
        ];

        it.each(routes)(
            "should refuse %s %s to other users",
            async (method: Method, path: string): Promise<void> => {
                const response: supertest.Response = await asAdmin(method, path, user.cookie)
                    .send({})
                    .expect(403);

                expect(response.body).toEqual({ error: Responses.notAuthorized });
            }
        );

        it.each(routes)(
            "should refuse %s %s with an API key",
            async (method: Method, path: string): Promise<void> => {
                const response: supertest.Response = await asAdmin(method, path)
                    .set("Authorization", `Bearer ${createApiKeyToken()}`)
                    .send({})
                    .expect(403);

                expect(response.body).toEqual({ error: Responses.ApiKeys.apiKeyNotAccepted });
            }
        );
    });
});

describeWithOauthClients("Admin OAuth clients from OAUTH_CLIENTS", (): void => {
    it("should list them as env clients without dates", async (): Promise<void> => {
        expect(await listedClients()).toContainEqual({
            id: "ci-app",
            name: "ci-app",
            redirectUris: ["http://localhost:5173/login/callback"],
            scopes: ["submit"],
            accountStatus: true,
            source: "env",
            createdAt: null,
            updatedAt: null
        });
    });

    it.each([
        ["patch", "/admin/oauth-clients/ci-other"],
        ["post", "/admin/oauth-clients/ci-other/secret"],
        ["delete", "/admin/oauth-clients/ci-other"]
    ])("should refuse %s %s", async (method: Method, path: string): Promise<void> => {
        const response: supertest.Response = await asAdmin(method, path)
            .send({ name: "Changed" })
            .expect(409);

        expect(response.body).toEqual({ error: Responses.OAuthClients.envClient });
    });

    it("should refuse to create a client with an env client's id", async (): Promise<void> => {
        const response: supertest.Response = await asAdmin("post", "/admin/oauth-clients")
            .send({ id: "ci-other", name: "Other app" })
            .expect(409);

        expect(response.body).toEqual({ error: Responses.OAuthClients.idTaken });
    });
});
