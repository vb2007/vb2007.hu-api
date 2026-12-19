import { MongoFieldFilter } from "@prisma/orm-mongo/query-ast/execution";
import type { MongoValue } from "@prisma/orm-mongo/value";

import { db } from "../prisma/db";
import { runQuery } from "../helpers/prisma";

export interface StoredOauthClient {
    id: string;
    name: string;
    secretHash: string;
    redirectUris: string[];
    scopes: string[];
    accountStatus: boolean;
    createdAt: Date;
    updatedAt: Date;
}

export type OauthClientChanges = Partial<
    Pick<StoredOauthClient, "name" | "redirectUris" | "scopes" | "accountStatus" | "secretHash">
>;

export const findStoredOauthClients = async (): Promise<StoredOauthClient[]> =>
    (await db.orm.oauthclients.all()) as StoredOauthClient[];

export const saveOauthClient = (client: StoredOauthClient) => db.orm.oauthclients.create(client);

export const addOauthClientIfMissing = ({ id, ...client }: StoredOauthClient) =>
    runQuery(
        db.query
            .from("oauthclients")
            .match(MongoFieldFilter.eq("_id", id))
            .upsertOne((f) =>
                Object.entries(client).map(([key, value]) =>
                    f.rawPath(key).setOnInsert(value as MongoValue)
                )
            )
    );

export const updateOauthClient = (id: string, changes: OauthClientChanges) =>
    db.orm.oauthclients.where({ id }).update({ ...changes, updatedAt: new Date() });

export const deleteOauthClient = (id: string) => db.orm.oauthclients.where({ id }).deleteAndCount();
