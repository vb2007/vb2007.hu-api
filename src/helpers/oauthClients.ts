import crypto from "crypto";
import dotenv from "dotenv";
import express from "express";
import { isPlainObject } from "lodash";

import { API_KEY_SCOPES } from "../constants/limits";
import { Responses } from "../constants/responses";
import { StoredOauthClient, findStoredOauthClients } from "../database/oauthClients";
import { hasOneAuthorization } from ".";

dotenv.config();

export interface OauthClient {
    id: string;
    name: string;
    secretHash: string;
    redirectUris: string[];
    scopes: string[];
    accountStatus: boolean;
}

export interface RegisteredClient extends OauthClient {
    source: "database" | "env";
    createdAt: Date | null;
    updatedAt: Date | null;
}

const clientFields: string[] = [
    "id",
    "name",
    "secretHash",
    "redirectUris",
    "scopes",
    "accountStatus"
];

export const creatableClientFields: string[] = [
    "id",
    "name",
    "redirectUris",
    "scopes",
    "accountStatus"
];

export const editableClientFields: string[] = ["name", "redirectUris", "scopes", "accountStatus"];

const namePattern: RegExp = /^[a-z0-9][a-z0-9-]{0,63}$/;

const secretHashPattern: RegExp = /^[0-9a-f]{64}$/;

const reservedIds: string[] = API_KEY_SCOPES.map((scope: string): string =>
    scope.split(":")[0].toLowerCase()
);

const isListOf = (value: unknown, isValid: (item: string) => boolean): value is string[] =>
    Array.isArray(value) &&
    value.every((item: unknown): boolean => typeof item === "string" && isValid(item));

const isName = (value: string): boolean => namePattern.test(value);

const loopbackHosts: string[] = ["localhost", "127.0.0.1", "[::1]"];

const isRedirectUrl = ({ protocol, hostname }: URL): boolean =>
    protocol === "https:" || (protocol === "http:" && loopbackHosts.includes(hostname));

const isRedirectUri = (value: string): boolean =>
    URL.canParse(value) && isRedirectUrl(new URL(value)) && !value.includes("#");

const fieldProblems: Record<string, (value: unknown) => string | null> = {
    id: (id) =>
        typeof id !== "string" || !isName(id)
            ? Responses.OAuthClients.invalidId
            : reservedIds.includes(id)
              ? Responses.OAuthClients.reservedId(id)
              : null,
    name: (name) =>
        typeof name !== "string" || name.trim() === "" ? Responses.OAuthClients.invalidName : null,
    secretHash: (secretHash) =>
        typeof secretHash !== "string" || !secretHashPattern.test(secretHash)
            ? Responses.OAuthClients.invalidSecretHash
            : null,
    redirectUris: (redirectUris) =>
        isListOf(redirectUris, isRedirectUri) ? null : Responses.OAuthClients.invalidRedirectUris,
    scopes: (scopes) =>
        isListOf(scopes, isName) && new Set(scopes).size === scopes.length
            ? null
            : Responses.OAuthClients.invalidScopes,
    accountStatus: (accountStatus) =>
        accountStatus !== undefined && typeof accountStatus !== "boolean"
            ? Responses.OAuthClients.invalidAccountStatus
            : null
};

export const clientProblem = (
    client: Record<string, unknown>,
    fields: string[] = clientFields
): string | null => {
    const unknownField: string | undefined = Object.keys(client).find(
        (field: string): boolean => !fields.includes(field)
    );

    if (unknownField !== undefined) {
        return Responses.OAuthClients.unknownField(unknownField, fields);
    }

    return fields.map((field: string) => fieldProblems[field](client[field])).find(Boolean) ?? null;
};

const parseJson = (value: string): unknown => {
    try {
        return JSON.parse(value);
    } catch {
        throw new Error("OAUTH_CLIENTS must be valid JSON");
    }
};

export const parseOauthClients = (value: string | undefined): OauthClient[] => {
    if (!value) {
        return [];
    }

    const clients: unknown = parseJson(value);

    if (!Array.isArray(clients)) {
        throw new Error("OAUTH_CLIENTS must be a JSON array of clients");
    }

    return clients.map((client: unknown, index: number): OauthClient => {
        const problem: string | null = isPlainObject(client)
            ? clientProblem(client as Record<string, unknown>)
            : "must be an object";

        if (problem) {
            throw new Error(`OAUTH_CLIENTS[${index}]: ${problem}`);
        }

        const parsed = client as OauthClient;

        if (clients.slice(0, index).some((other: OauthClient): boolean => other.id === parsed.id)) {
            throw new Error(`OAUTH_CLIENTS[${index}]: id ${parsed.id} is used twice`);
        }

        return { ...parsed, accountStatus: parsed.accountStatus === true };
    });
};

const envClients: RegisteredClient[] = parseOauthClients(process.env.OAUTH_CLIENTS).map(
    (client: OauthClient): RegisteredClient => ({
        ...client,
        source: "env",
        createdAt: null,
        updatedAt: null
    })
);

let clients: Map<string, RegisteredClient> = new Map(
    envClients.map((client: RegisteredClient) => [client.id, client])
);

const loadStoredClients = async (): Promise<string[]> => {
    const stored: RegisteredClient[] = (await findStoredOauthClients()).map(
        (client: StoredOauthClient): RegisteredClient => ({ ...client, source: "database" })
    );

    clients = new Map(
        [...envClients, ...stored].map((client: RegisteredClient) => [client.id, client])
    );

    return stored
        .filter(({ id }: RegisteredClient): boolean => envClients.some((env) => env.id === id))
        .map(({ id }: RegisteredClient): string => id);
};

let loading: Promise<string[]> = Promise.resolve([]);

export const loadOauthClients = (): Promise<string[]> => {
    loading = loading.catch((): string[] => []).then(loadStoredClients);

    return loading;
};

export const findClient = (id: string): RegisteredClient | null => clients.get(id) ?? null;

export const listClients = (): RegisteredClient[] =>
    [...clients.values()].sort((a: RegisteredClient, b: RegisteredClient): number =>
        a.id < b.id ? -1 : 1
    );

export const clientScopes = ({ id, scopes }: OauthClient): string[] =>
    scopes.map((scope: string): string => `${id}:${scope}`);

export const isAppScope = (scope: string): boolean =>
    [...clients.values()].some((client: OauthClient): boolean =>
        clientScopes(client).includes(scope)
    );

export const hashClientSecret = (secret: string): string =>
    crypto.createHash("sha256").update(secret).digest("hex");

export const clientSecretMatches = ({ secretHash }: OauthClient, secret: string): boolean =>
    crypto.timingSafeEqual(
        Buffer.from(hashClientSecret(secret), "hex"),
        Buffer.from(secretHash, "hex")
    );

const basicPattern: RegExp = /^basic +([A-Za-z0-9+/]+={0,2})$/i;

export const basicCredentialsOf = (
    authorization: string
): { id: string; secret: string } | null => {
    const [, encoded] = basicPattern.exec(authorization) ?? [];
    const credentials: string = Buffer.from(encoded ?? "", "base64").toString("utf8");
    const separator: number = credentials.indexOf(":");

    return separator > 0
        ? { id: credentials.slice(0, separator), secret: credentials.slice(separator + 1) }
        : null;
};

export const clientOf = (req: express.Request): OauthClient | null => {
    const credentials = basicCredentialsOf(
        hasOneAuthorization(req) ? req.headers.authorization : ""
    );
    const client: OauthClient | null = credentials && findClient(credentials.id);

    return client && clientSecretMatches(client, credentials.secret) ? client : null;
};

export const answerRejectedClient = (res: express.Response) => {
    res.locals.clientRejected = true;
    res.set("WWW-Authenticate", 'Basic realm="vb2007.hu"');

    return res
        .status(401)
        .json({ error: "invalid_client", error_description: Responses.OAuth.invalidClient });
};

export const wasClientRejected = (res: express.Response): boolean =>
    res.locals.clientRejected === true;
