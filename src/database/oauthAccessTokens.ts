import { MongoFieldFilter } from "@prisma/orm-mongo/query-ast/execution";

import { db } from "../prisma/db";
import { allOf, firstOf } from "../helpers/prisma";

export interface OauthAccessToken {
    clientId: string;
    userId: string;
    expiresAt: Date;
}

export const saveOauthAccessToken = (hash: string, token: OauthAccessToken) =>
    db.orm.oauthaccesstokens.create({ id: hash, ...token });

export const findOauthAccessToken = (hash: string) =>
    firstOf(
        db.query
            .from("oauthaccesstokens")
            .match(
                allOf(
                    MongoFieldFilter.eq("_id", hash),
                    MongoFieldFilter.gt("expiresAt", new Date())
                )
            )
            .build()
    );

export const deleteUserOauthAccessTokens = (userId: string) =>
    db.orm.oauthaccesstokens.where({ userId }).deleteAndCount();

export const deleteClientOauthAccessTokens = (clientId: string) =>
    db.orm.oauthaccesstokens.where({ clientId }).deleteAndCount();
