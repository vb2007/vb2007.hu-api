import crypto from "crypto";
import express from "express";
import { isEmpty, isPlainObject, pick, without } from "lodash";

import {
    countUsers,
    deleteUserById,
    findUserIdsByUsernamePart,
    findUsernamesByIds,
    findUsersWithUploadUsage,
    getUserById,
    getUserUploadQuota,
    renameUser as renameStoredUser,
    revokeUserSession,
    setUserSuspension,
    setUserUploadMaxFileSize,
    setUserUploadQuota
} from "../database/users";
import { Settings, updateSettings as updateStoredSettings } from "../database/settings";
import { deleteClientOauthCodes, deleteUserOauthCodes } from "../database/oauthCodes";
import {
    deleteClientOauthAccessTokens,
    deleteUserOauthAccessTokens
} from "../database/oauthAccessTokens";
import {
    deleteOauthClient as deleteStoredOauthClient,
    saveOauthClient,
    updateOauthClient
} from "../database/oauthClients";
import {
    findUploads,
    findUploadsByUser,
    getUploadTotalsByVisibility
} from "../database/userUploads";
import { countPastes, countPastesByUser, findPastesWithOwners } from "../database/pastebin";
import { countShortUrls, countShortUrlsByUser, findShortUrls } from "../database/shortUrls";
import {
    countPendingRegistrations,
    deletePendingRegistrationById,
    findPendingRegistrations
} from "../database/pendingRegistrations";
import { resetMfa } from "../database/mfa";
import { removeAllApiKeys, removeScopesFromApiKeys } from "../database/apiKeys";
import { toApiKeyListItem } from "../helpers/apiKeys";
import { Responses } from "../constants/responses";
import { SecurityChanges } from "../constants/emails";
import { isSuperuserEmail } from "../helpers";
import { toAccountStatus } from "../helpers/accountStatus";
import {
    ClearedCodeFailures,
    clearCodeFailuresOf,
    findInvalidAdminPasteListParam,
    findInvalidPendingRegistrationListParam,
    findInvalidUserListParam,
    isRateLimitEmail,
    isMaxFileSize,
    isRateLimitIp,
    isUploadQuota,
    toAdminPaste,
    toAdminPasteListOptions,
    toAdminPendingRegistration,
    toAdminShortUrl,
    toAdminUser,
    toPendingRegistrationListOptions,
    toUploadOwners,
    toUploadTotals,
    toUserListOptions
} from "../helpers/admin";
import { readMailBudget } from "../helpers/mail";
import { mfaResetPaths } from "../helpers/mfa";
import { mailSecurityNotice } from "../helpers/securityNotice";
import { toPastePagination } from "../helpers/pastebin";
import { isDuplicateKeyError, validateObjectId } from "../helpers/prisma";
import {
    findInvalidShortUrlListParam,
    toShortUrlListOptions,
    toShortUrlPagination
} from "../helpers/shortUrls";
import { calculateUploadUsage, getAdminSettings, getUploadDefaults } from "../helpers/uploadQuota";
import { removeUserContent } from "../helpers/userContent";
import { isUsernameTaken, usernameFormatError } from "../helpers/username";
import { clearRateLimits } from "../middlewares/rateLimit";
import {
    OauthClient,
    RegisteredClient,
    clientProblem,
    creatableClientFields,
    editableClientFields,
    findClient,
    hashClientSecret,
    listClients,
    loadOauthClients
} from "../helpers/oauthClients";
import {
    findInvalidUploadListParam,
    toUploadListOptions,
    toUploadPagination,
    toUploadResponse
} from "../helpers/userUploads";

export const listUsers = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const invalidParam: string | undefined = findInvalidUserListParam(req.query);

        if (invalidParam) {
            return res.status(400).json({ error: Responses.invalidQuery(invalidParam) });
        }

        const options = toUserListOptions(req.query);

        const [[users, total], defaults] = await Promise.all([
            findUsersWithUploadUsage(options),
            getUploadDefaults()
        ]);

        return res.status(200).json({
            users: users.map((user) => toAdminUser(user, user.uploadUsage, defaults)),
            pagination: {
                limit: options.limit,
                page: options.page,
                total,
                pages: Math.ceil(total / options.limit),
                sortBy: options.sortBy,
                sortOrder: options.sortOrder
            }
        });
    } catch (error) {
        return next(error);
    }
};

export const getUserDetailsById = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const { id } = req.params;

        if (!validateObjectId(id, res)) {
            return;
        }

        const user = await getUserById(id);

        if (!user) {
            return res.status(404).json({ error: Responses.Admin.userNotFound });
        }

        const [usage, pastes, shortUrls, defaults] = await Promise.all([
            calculateUploadUsage(id),
            countPastesByUser(id),
            countShortUrlsByUser(id),
            getUploadDefaults()
        ]);

        return res.status(200).json({
            user: {
                ...toAdminUser(user, usage, defaults),
                ...toAccountStatus(user.authentication),
                githubLogin: user.githubLogin ?? null,
                counts: { pastes, shortUrls, uploads: usage.count },
                apiKeys: (user.authentication?.apiKeys ?? []).map(toApiKeyListItem)
            }
        });
    } catch (error) {
        return next(error);
    }
};

export const updateUserUploadQuota = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const { id } = req.params;

        if (!validateObjectId(id, res)) {
            return;
        }

        if (!(await getUserUploadQuota(id))) {
            return res.status(404).json({ error: Responses.Admin.userNotFound });
        }

        const { quotaBytes } = req.body ?? {};

        if (!isUploadQuota(quotaBytes)) {
            return res.status(400).json({ error: Responses.Admin.invalidQuota });
        }

        await setUserUploadQuota(id, quotaBytes);

        const [user, usage, defaults] = await Promise.all([
            getUserUploadQuota(id),
            calculateUploadUsage(id),
            getUploadDefaults()
        ]);

        if (!user) {
            return res.status(404).json({ error: Responses.Admin.userNotFound });
        }

        return res.status(200).json({
            message: Responses.Admin.quotaUpdatedSuccess,
            user: toAdminUser(user, usage, defaults)
        });
    } catch (error) {
        return next(error);
    }
};

export const updateUserUploadMaxFileSize = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const { id } = req.params;

        if (!validateObjectId(id, res)) {
            return;
        }

        if (!(await getUserUploadQuota(id))) {
            return res.status(404).json({ error: Responses.Admin.userNotFound });
        }

        const { maxFileSizeBytes } = req.body ?? {};

        if (!isMaxFileSize(maxFileSizeBytes)) {
            return res.status(400).json({ error: Responses.Admin.invalidMaxFileSize });
        }

        await setUserUploadMaxFileSize(id, maxFileSizeBytes);

        const [user, usage, defaults] = await Promise.all([
            getUserUploadQuota(id),
            calculateUploadUsage(id),
            getUploadDefaults()
        ]);

        if (!user) {
            return res.status(404).json({ error: Responses.Admin.userNotFound });
        }

        return res.status(200).json({
            message: Responses.Admin.maxFileSizeUpdatedSuccess,
            user: toAdminUser(user, usage, defaults)
        });
    } catch (error) {
        return next(error);
    }
};

export const renameUser = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const { id } = req.params;

        if (!validateObjectId(id, res)) {
            return;
        }

        const user = await getUserById(id);

        if (!user) {
            return res.status(404).json({ error: Responses.Admin.userNotFound });
        }

        const { username } = req.body ?? {};

        if (typeof username !== "string" || !username) {
            return res.status(400).json({ error: Responses.Users.missingUsername });
        }

        const usernameError: string | null = usernameFormatError(username);
        if (usernameError) {
            return res.status(400).json({ error: usernameError });
        }

        if (await isUsernameTaken(username, user._id)) {
            return res.status(409).json({ error: Responses.Authentication.usernameTaken });
        }

        const { matchedCount } = await renameStoredUser(id, username);

        if (matchedCount === 0) {
            return res.status(404).json({ error: Responses.Admin.userNotFound });
        }

        const [renamedUser, usage, defaults] = await Promise.all([
            getUserUploadQuota(id),
            calculateUploadUsage(id),
            getUploadDefaults()
        ]);

        if (!renamedUser) {
            return res.status(404).json({ error: Responses.Admin.userNotFound });
        }

        return res.status(200).json({
            message: Responses.Admin.userRenamedSuccess,
            user: toAdminUser(renamedUser, usage, defaults)
        });
    } catch (error) {
        if (isDuplicateKeyError(error)) {
            return res.status(409).json({ error: Responses.Authentication.usernameTaken });
        }

        return next(error);
    }
};

export const updateUserSuspension = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const { id } = req.params;

        if (!validateObjectId(id, res)) {
            return;
        }

        const target = await getUserUploadQuota(id);

        if (!target) {
            return res.status(404).json({ error: Responses.Admin.userNotFound });
        }

        const { suspended } = req.body ?? {};

        if (typeof suspended !== "boolean") {
            return res.status(400).json({ error: Responses.Admin.invalidSuspension });
        }

        if (isSuperuserEmail(target.email)) {
            return res.status(409).json({ error: Responses.Admin.superuserSuspension });
        }

        await setUserSuspension(id, suspended);
        await deleteUserOauthCodes(id);
        await deleteUserOauthAccessTokens(id);

        const [user, usage, defaults] = await Promise.all([
            getUserUploadQuota(id),
            calculateUploadUsage(id),
            getUploadDefaults()
        ]);

        if (!user) {
            return res.status(404).json({ error: Responses.Admin.userNotFound });
        }

        return res.status(200).json({
            message: suspended
                ? Responses.Admin.userSuspendedSuccess
                : Responses.Admin.userUnsuspendedSuccess,
            user: toAdminUser(user, usage, defaults)
        });
    } catch (error) {
        return next(error);
    }
};

export const listUserUploads = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const { id } = req.params;

        if (!validateObjectId(id, res)) {
            return;
        }

        const invalidParam: string | undefined = findInvalidUploadListParam(req.query);

        if (invalidParam) {
            return res.status(400).json({ error: Responses.invalidQuery(invalidParam) });
        }

        const user = await getUserById(id);

        if (!user) {
            return res.status(404).json({ error: Responses.Admin.userNotFound });
        }

        const options = toUploadListOptions(req.query);

        const [uploads, total] = await findUploadsByUser(id, options);

        return res.status(200).json({
            user: { id: user._id, username: user.username },
            uploads: uploads.map(toUploadResponse),
            pagination: toUploadPagination(options, total)
        });
    } catch (error) {
        return next(error);
    }
};

export const listUploads = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const invalidParam: string | undefined = findInvalidUploadListParam(req.query);

        if (invalidParam) {
            return res.status(400).json({ error: Responses.invalidQuery(invalidParam) });
        }

        const options = toUploadListOptions(req.query);

        const [uploads, total] = await findUploads(
            options,
            options.q ? await findUserIdsByUsernamePart(options.q) : []
        );

        const owners = toUploadOwners(
            await findUsernamesByIds(uploads.map((upload) => upload.uploadedBy))
        );

        return res.status(200).json({
            uploads: uploads.map((upload) => ({
                ...toUploadResponse(upload),
                owner: owners.get(upload.uploadedBy.toString()) ?? null
            })),
            pagination: toUploadPagination(options, total)
        });
    } catch (error) {
        return next(error);
    }
};

export const listShortUrls = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const invalidParam: string | undefined = findInvalidShortUrlListParam(req.query);

        if (invalidParam) {
            return res.status(400).json({ error: Responses.invalidQuery(invalidParam) });
        }

        const options = toShortUrlListOptions(req.query, 20);

        const [shortUrls, total] = await findShortUrls(options);

        return res.status(200).json({
            shortUrls: shortUrls.map(toAdminShortUrl),
            pagination: toShortUrlPagination(options, total)
        });
    } catch (error) {
        return next(error);
    }
};

export const getMailBudget = (req: express.Request, res: express.Response) =>
    res.status(200).json(readMailBudget());

export const deleteUser = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const { id } = req.params;

        if (!validateObjectId(id, res)) {
            return;
        }

        const user = await getUserById(id);

        if (!user) {
            return res.status(404).json({ error: Responses.Admin.userNotFound });
        }

        if (isSuperuserEmail(user.email)) {
            return res.status(409).json({ error: Responses.Admin.cannotDeleteSuperuser });
        }

        const userId: string = user._id;

        await removeUserContent(userId);
        await deleteUserById(userId);
        await removeUserContent(userId);

        return res.status(200).json({ message: Responses.Admin.userDeletedSuccess });
    } catch (error) {
        return next(error);
    }
};

export const logoutUser = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const { id } = req.params;

        if (!validateObjectId(id, res)) {
            return;
        }

        const { identity } = req;

        if (identity.apiKeyId !== undefined && String(identity._id) === id.toLowerCase()) {
            return res.status(409).json({ error: Responses.Admin.superuserLogout });
        }

        const user = await revokeUserSession(id);

        if (!user) {
            return res.status(404).json({ error: Responses.Admin.userNotFound });
        }

        return res.status(200).json({
            message: Responses.Admin.userLoggedOutSuccess,
            user: { id: user._id, username: user.username }
        });
    } catch (error) {
        return next(error);
    }
};

export const revokeUserApiKeys = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const { id } = req.params;

        if (!validateObjectId(id, res)) {
            return;
        }

        const user = await removeAllApiKeys(id);

        if (!user) {
            return res.status(404).json({ error: Responses.Admin.userNotFound });
        }

        const revoked: number = user.authentication?.apiKeys?.length ?? 0;

        res.status(200).json({
            message: Responses.Admin.userApiKeysRevokedSuccess,
            user: { id: user._id, username: user.username },
            revoked
        });

        if (revoked > 0) {
            await mailSecurityNotice(user, SecurityChanges.apiKeysRevoked);
        }
    } catch (error) {
        return next(error);
    }
};

export const resetUserMfa = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const { id } = req.params;

        if (!validateObjectId(id, res)) {
            return;
        }

        const user = await getUserById(id);

        if (!user) {
            return res.status(404).json({ error: Responses.Admin.userNotFound });
        }

        if (isSuperuserEmail(user.email)) {
            return res.status(409).json({ error: Responses.Admin.superuserMfaReset });
        }

        const { matchedCount } = await resetMfa(id, mfaResetPaths);

        if (matchedCount === 0) {
            return res.status(404).json({ error: Responses.Admin.userNotFound });
        }

        res.status(200).json({ message: Responses.Admin.userMfaResetSuccess });

        await mailSecurityNotice(user, SecurityChanges.mfaReset);
    } catch (error) {
        return next(error);
    }
};

export const getStats = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const [users, pastes, shortUrls, uploadGroups, pendingRegistrations, settings] =
            await Promise.all([
                countUsers(),
                countPastes(),
                countShortUrls(),
                getUploadTotalsByVisibility(),
                countPendingRegistrations(),
                getAdminSettings()
            ]);

        return res.status(200).json({
            users,
            pastes,
            shortUrls,
            uploads: toUploadTotals(uploadGroups),
            pendingRegistrations,
            settings
        });
    } catch (error) {
        return next(error);
    }
};

export const updateSettings = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const changes: Partial<Settings> = pick(req.body, [
            "defaultUploadQuotaBytes",
            "maxFileSizeBytes"
        ]);

        if (isEmpty(changes)) {
            return res.status(400).json({ error: Responses.Admin.noSettingsToUpdate });
        }

        if (
            "defaultUploadQuotaBytes" in changes &&
            !isUploadQuota(changes.defaultUploadQuotaBytes)
        ) {
            return res.status(400).json({ error: Responses.Admin.invalidDefaultQuota });
        }

        if ("maxFileSizeBytes" in changes && !isMaxFileSize(changes.maxFileSizeBytes)) {
            return res.status(400).json({ error: Responses.Admin.invalidDefaultMaxFileSize });
        }

        await updateStoredSettings(changes);

        return res.status(200).json({
            message: Responses.Admin.settingsUpdatedSuccess,
            settings: await getAdminSettings()
        });
    } catch (error) {
        return next(error);
    }
};

export const clearRateLimitLockouts = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const { email, ip, clientId } = req.body ?? {};

        if (email === undefined && ip === undefined && clientId === undefined) {
            return res.status(400).json({ error: Responses.Admin.rateLimitTargetMissing });
        }

        if (email !== undefined && !isRateLimitEmail(email)) {
            return res.status(400).json({ error: Responses.Admin.invalidRateLimitEmail });
        }

        if (ip !== undefined && !isRateLimitIp(ip)) {
            return res.status(400).json({ error: Responses.Admin.invalidRateLimitIp });
        }

        if (clientId !== undefined && !(typeof clientId === "string" && findClient(clientId))) {
            return res.status(400).json({ error: Responses.Admin.invalidRateLimitClientId });
        }

        const codeFailures: ClearedCodeFailures =
            email === undefined ? { cleared: [] } : await clearCodeFailuresOf(email);

        return res.status(200).json({
            message: Responses.Admin.rateLimitsCleared,
            cleared: [
                ...(await clearRateLimits(email, ip, codeFailures.userId, clientId)),
                ...codeFailures.cleared
            ]
        });
    } catch (error) {
        return next(error);
    }
};

export const listPastes = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const invalidParam: string | undefined = findInvalidAdminPasteListParam(req.query);

        if (invalidParam) {
            return res.status(400).json({ error: Responses.invalidQuery(invalidParam) });
        }

        const options = toAdminPasteListOptions(req.query);

        const [pastes, total] = await findPastesWithOwners(options);

        return res.status(200).json({
            pastes: pastes.map(toAdminPaste),
            pagination: toPastePagination(options, total)
        });
    } catch (error) {
        return next(error);
    }
};

export const listPendingRegistrations = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const invalidParam: string | undefined = findInvalidPendingRegistrationListParam(req.query);

        if (invalidParam) {
            return res.status(400).json({ error: Responses.invalidQuery(invalidParam) });
        }

        const options = toPendingRegistrationListOptions(req.query);

        const [pendingRegistrations, total] = await findPendingRegistrations(options);

        return res.status(200).json({
            pendingRegistrations: pendingRegistrations.map(toAdminPendingRegistration),
            pagination: {
                limit: options.limit,
                page: options.page,
                total,
                pages: Math.ceil(total / options.limit)
            }
        });
    } catch (error) {
        return next(error);
    }
};

export const removePendingRegistration = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const { id } = req.params;

        if (!validateObjectId(id, res)) {
            return;
        }

        const { deletedCount } = await deletePendingRegistrationById(id);

        if (!deletedCount) {
            return res.status(404).json({ error: Responses.Admin.pendingRegistrationNotFound });
        }

        return res.status(200).json({ message: Responses.Admin.pendingRegistrationRemovedSuccess });
    } catch (error) {
        return next(error);
    }
};

const toAdminClient = (client: RegisteredClient) =>
    pick(client, [
        "id",
        "name",
        "redirectUris",
        "scopes",
        "accountStatus",
        "source",
        "createdAt",
        "updatedAt"
    ]);

const bodyOf = (req: express.Request): Record<string, unknown> =>
    isPlainObject(req.body) ? req.body : {};

const createClientSecret = (): string => crypto.randomBytes(32).toString("hex");

const appScopesPattern = (id: string, scopes: string[] = ["[a-z0-9-]+"]): RegExp =>
    new RegExp(`^${id}:(?:${scopes.join("|")})$`);

const storedClientOf = (req: express.Request, res: express.Response): RegisteredClient | null => {
    const client: RegisteredClient | null = findClient(req.params.id);

    if (!client) {
        res.status(404).json({ error: Responses.OAuth.clientNotFound });
        return null;
    }

    if (client.source === "env") {
        res.status(409).json({ error: Responses.OAuthClients.envClient });
        return null;
    }

    return client;
};

export const listOauthClients = (req: express.Request, res: express.Response) =>
    res.status(200).json({ clients: listClients().map(toAdminClient) });

export const createOauthClient = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const fields: Record<string, unknown> = {
            redirectUris: [],
            scopes: [],
            accountStatus: false,
            ...bodyOf(req)
        };
        const problem: string | null = clientProblem(fields, creatableClientFields);

        if (problem) {
            return res.status(400).json({ error: problem });
        }

        const client = fields as unknown as Omit<OauthClient, "secretHash">;

        if (findClient(client.id)) {
            return res.status(409).json({ error: Responses.OAuthClients.idTaken });
        }

        const secret: string = createClientSecret();
        const now: Date = new Date();

        await saveOauthClient({
            ...client,
            secretHash: hashClientSecret(secret),
            createdAt: now,
            updatedAt: now
        });
        await loadOauthClients();

        return res.status(201).json({ client: toAdminClient(findClient(client.id)), secret });
    } catch (error) {
        if (isDuplicateKeyError(error)) {
            return res.status(409).json({ error: Responses.OAuthClients.idTaken });
        }

        return next(error);
    }
};

export const updateOauthClientDetails = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const client: RegisteredClient | null = storedClientOf(req, res);

        if (!client) {
            return;
        }

        const changes: Record<string, unknown> = bodyOf(req);

        if (isEmpty(changes)) {
            return res.status(400).json({ error: Responses.OAuthClients.noChanges });
        }

        const problem: string | null = clientProblem(
            { ...pick(client, editableClientFields), ...changes },
            editableClientFields
        );

        if (problem) {
            return res.status(400).json({ error: problem });
        }

        if (!(await updateOauthClient(client.id, changes))) {
            return res.status(404).json({ error: Responses.OAuth.clientNotFound });
        }

        await loadOauthClients();

        const removedScopes: string[] = without(
            client.scopes,
            ...((changes.scopes as string[]) ?? client.scopes)
        );

        if (removedScopes.length > 0) {
            await removeScopesFromApiKeys(appScopesPattern(client.id, removedScopes));
        }

        return res.status(200).json({ client: toAdminClient(findClient(client.id)) });
    } catch (error) {
        return next(error);
    }
};

export const rotateOauthClientSecret = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const client: RegisteredClient | null = storedClientOf(req, res);

        if (!client) {
            return;
        }

        const secret: string = createClientSecret();

        if (!(await updateOauthClient(client.id, { secretHash: hashClientSecret(secret) }))) {
            return res.status(404).json({ error: Responses.OAuth.clientNotFound });
        }

        await loadOauthClients();

        return res.status(200).json({ secret });
    } catch (error) {
        return next(error);
    }
};

export const deleteOauthClient = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const client: RegisteredClient | null = storedClientOf(req, res);

        if (!client) {
            return;
        }

        const deleted: number = await deleteStoredOauthClient(client.id);
        await loadOauthClients();

        if (!deleted) {
            return res.status(404).json({ error: Responses.OAuth.clientNotFound });
        }

        await deleteClientOauthCodes(client.id);
        await deleteClientOauthAccessTokens(client.id);
        await removeScopesFromApiKeys(appScopesPattern(client.id));

        return res.status(200).json({ message: Responses.OAuthClients.deletedSuccess });
    } catch (error) {
        return next(error);
    }
};
