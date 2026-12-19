import { ensureIndexes } from "./009-ensure-indexes";
import { importOauthClients } from "./014-oauth-clients";

export type Migration = {
    name: string;
    up: () => Promise<void>;
};

export const migrations: Migration[] = [
    { name: "009-ensure-indexes", up: ensureIndexes },
    { name: "010-api-key-index", up: ensureIndexes },
    { name: "011-session-token-index", up: ensureIndexes },
    { name: "012-oauth-codes", up: ensureIndexes },
    { name: "013-oauth-access-tokens", up: ensureIndexes },
    { name: "014-oauth-clients", up: (): Promise<void> => importOauthClients() }
];
