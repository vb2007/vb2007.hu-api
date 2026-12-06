import { MongoFieldFilter } from "@prisma/orm-mongo/query-ast/execution";
import type { MongoValue } from "@prisma/orm-mongo/value";

import { db } from "../prisma/db";
import { runQuery } from "../helpers/prisma";

const settingsId: string = "global";

export interface Settings {
    defaultUploadQuotaBytes: number | null;
    maxFileSizeBytes: number | null;
}

export const getSettings = () => db.orm.settings.where({ id: settingsId }).first();

export const updateSettings = (changes: Partial<Settings>) =>
    runQuery(
        db.query
            .from("settings")
            .match(MongoFieldFilter.eq("_id", settingsId))
            .upsertOne((f) =>
                Object.entries(changes).map(([key, value]) =>
                    f.rawPath(key).set(value as MongoValue)
                )
            )
    );
