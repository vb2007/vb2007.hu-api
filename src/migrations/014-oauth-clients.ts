import { addOauthClientIfMissing } from "../database/oauthClients";
import { parseOauthClients } from "../helpers/oauthClients";

export const importOauthClients = async (
    value: string | undefined = process.env.OAUTH_CLIENTS
): Promise<void> => {
    const now: Date = new Date();

    for (const client of parseOauthClients(value)) {
        await addOauthClientIfMissing({ ...client, createdAt: now, updatedAt: now });
    }
};
