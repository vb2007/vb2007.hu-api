import net from "net";
import { ObjectId } from "@prisma/orm-mongo/bson";

import { LIST_MAX_LIMIT } from "../constants/limits";
import { AdminPasteListOptions, PasteWithOwner } from "../database/pastebin";
import {
    PendingRegistrationListOptions,
    clearPendingRegistrationFailures
} from "../database/pendingRegistrations";
import { ShortUrlWithOwner } from "../database/shortUrls";
import { SortOrder, UploadVisibility, sortOrders } from "../database/userUploads";
import {
    UserListOptions,
    UserSortField,
    clearCodeFailures,
    userSortFields
} from "../database/users";
import { isNonEmptyString, isSuperuserEmail, normalizeEmail } from ".";
import { EmailCodeFailures, areCodeFailuresCounting } from "./emailCodes";
import { isIntegerInRange, isListQuery } from "./userUploads";
import { pasteListValidators, toPasteListOptions } from "./pastebin";
import { UploadDefaults, UploadUsage } from "./uploadQuota";

export interface AdminUser {
    id: string;
    username: string;
    email: string;
    createdAt: string;
    isSuperuser: boolean;
    suspendedAt: string | null;
    uploads: {
        usedBytes: number;
        count: number;
        quotaBytes: number;
        hasCustomQuota: boolean;
        maxFileSizeBytes: number;
        hasCustomMaxFileSize: boolean;
    };
}

interface AdminUserRecord {
    _id: string;
    username: string;
    email: string;
    createdAt?: Date;
    uploadQuotaBytes?: number | null;
    uploadMaxFileSizeBytes?: number | null;
    suspendedAt?: Date | null;
}

export const toAdminUser = (
    user: AdminUserRecord,
    usage: Pick<UploadUsage, "usedBytes" | "count">,
    defaults: UploadDefaults
): AdminUser => ({
    id: user._id,
    username: user.username,
    email: user.email,
    createdAt: (user.createdAt ?? new ObjectId(user._id).getTimestamp()).toISOString(),
    isSuperuser: isSuperuserEmail(user.email),
    suspendedAt: user.suspendedAt?.toISOString() ?? null,
    uploads: {
        usedBytes: usage.usedBytes,
        count: usage.count,
        quotaBytes: user.uploadQuotaBytes ?? defaults.defaultUploadQuotaBytes,
        hasCustomQuota: user.uploadQuotaBytes != null,
        maxFileSizeBytes: user.uploadMaxFileSizeBytes ?? defaults.maxFileSizeBytes,
        hasCustomMaxFileSize: user.uploadMaxFileSizeBytes != null
    }
});

export const isUploadQuota = (value: unknown): value is number | null =>
    value === null || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);

export const isMaxFileSize = (value: unknown): value is number | null =>
    value === null || (typeof value === "number" && Number.isSafeInteger(value) && value >= 1);

export const isRateLimitEmail = (value: unknown): value is string =>
    isNonEmptyString(value) && isNonEmptyString(normalizeEmail(value));

export const isRateLimitIp = (value: unknown): value is string =>
    typeof value === "string" && net.isIP(value) !== 0;

export interface ClearedCodeFailures {
    userId?: string;
    cleared: string[];
}

export const clearCodeFailuresOf = async (email: string): Promise<ClearedCodeFailures> => {
    const normalizedEmail: string = normalizeEmail(email);
    const [user, pendingRegistration] = await Promise.all([
        clearCodeFailures(normalizedEmail),
        clearPendingRegistrationFailures(normalizedEmail)
    ]);
    const failures: Record<string, EmailCodeFailures | undefined> = {
        passwordResetCodeFailures: user?.authentication?.passwordResetFailures,
        emailChangeCodeFailures: user?.authentication?.emailChangeFailures,
        emailChangeSends: user?.authentication?.emailChangeSends,
        registrationCodeFailures: pendingRegistration?.failures,
        mfaCodeFailures: user?.authentication?.mfaFailures,
        mfaEmailSends: user?.authentication?.mfaEmailSends,
        securityNotices: user?.authentication?.securityNotices
    };

    return {
        userId: user?._id,
        cleared: Object.keys(failures).filter((name: string): boolean =>
            areCodeFailuresCounting(failures[name])
        )
    };
};

const userListValidators: Record<keyof UserListOptions, (value: unknown) => boolean> = {
    limit: (value) => isIntegerInRange(value, 1, LIST_MAX_LIMIT),
    page: (value) => isIntegerInRange(value, 1, Number.MAX_SAFE_INTEGER),
    sortBy: (value) => userSortFields.includes(value as UserSortField),
    sortOrder: (value) => sortOrders.includes(value as SortOrder),
    q: isListQuery
};

export const findInvalidUserListParam = (query: Record<string, unknown>): string | undefined =>
    Object.keys(userListValidators).find(
        (param: keyof UserListOptions) =>
            query[param] !== undefined && !userListValidators[param](query[param])
    );

export const toUserListOptions = (query: Record<string, unknown>): UserListOptions => ({
    limit: Number(query.limit ?? 20),
    page: Number(query.page ?? 1),
    sortBy: (query.sortBy ?? "usedBytes") as UserSortField,
    sortOrder: (query.sortOrder ?? "desc") as SortOrder,
    q: query.q as string | undefined
});

export interface AdminShortUrl {
    shortenedUrl: string;
    originalUrl: string;
    addedOn: Date;
    owner: { id: string; username: string } | null;
}

export const toAdminShortUrl = ({
    shortenedUrl,
    originalUrl,
    addedOn,
    ownerId,
    ownerUsername
}: ShortUrlWithOwner): AdminShortUrl => ({
    shortenedUrl,
    originalUrl,
    addedOn,
    owner: ownerId ? { id: ownerId.toString(), username: ownerUsername as string } : null
});

export interface UploadOwner {
    id: string;
    username: string;
}

export const toUploadOwners = (
    users: { _id: string; username: string }[]
): Map<string, UploadOwner> =>
    new Map(users.map((user) => [user._id, { id: user._id, username: user.username }]));

export interface UploadTotals {
    total: number;
    public: number;
    private: number;
    storedBytes: number;
}

export const toUploadTotals = (
    groups: { _id: UploadVisibility; bytes: number; count: number }[]
): UploadTotals => {
    const countOf = (visibility: UploadVisibility): number =>
        groups.find(({ _id }) => _id === visibility)?.count ?? 0;

    return {
        total: groups.reduce((total, { count }) => total + count, 0),
        public: countOf("public"),
        private: countOf("private"),
        storedBytes: groups.reduce((total, { bytes }) => total + bytes, 0)
    };
};

export interface AdminPaste {
    id: string;
    language: string | null;
    preview: string;
    addedOn: Date;
    owner: UploadOwner | null;
}

export const toAdminPaste = (paste: PasteWithOwner): AdminPaste => ({
    id: paste._id.toString(),
    language: paste.language ?? null,
    preview: paste.preview,
    addedOn: paste.addedOn,
    owner: paste.ownerId
        ? { id: paste.ownerId.toString(), username: paste.ownerUsername as string }
        : null
});

const adminPasteListValidators: Record<keyof AdminPasteListOptions, (value: unknown) => boolean> = {
    ...pasteListValidators,
    q: userListValidators.q
};

export const findInvalidAdminPasteListParam = (
    query: Record<string, unknown>
): string | undefined =>
    Object.keys(adminPasteListValidators).find(
        (param: keyof AdminPasteListOptions) =>
            query[param] !== undefined && !adminPasteListValidators[param](query[param])
    );

export const toAdminPasteListOptions = (query: Record<string, unknown>): AdminPasteListOptions => ({
    ...toPasteListOptions(query, 20),
    q: query.q as string | undefined
});

export interface AdminPendingRegistration {
    id: string;
    email: string;
    expiresAt: string;
}

export const toAdminPendingRegistration = (pending: {
    _id: string;
    email: string;
    expiresAt: Date;
}): AdminPendingRegistration => ({
    id: pending._id,
    email: pending.email,
    expiresAt: pending.expiresAt.toISOString()
});

const pendingRegistrationListValidators: Record<
    keyof PendingRegistrationListOptions,
    (value: unknown) => boolean
> = {
    limit: userListValidators.limit,
    page: userListValidators.page,
    q: userListValidators.q
};

export const findInvalidPendingRegistrationListParam = (
    query: Record<string, unknown>
): string | undefined =>
    Object.keys(pendingRegistrationListValidators).find(
        (param: keyof PendingRegistrationListOptions) =>
            query[param] !== undefined && !pendingRegistrationListValidators[param](query[param])
    );

export const toPendingRegistrationListOptions = (
    query: Record<string, unknown>
): PendingRegistrationListOptions => ({
    limit: Number(query.limit ?? 20),
    page: Number(query.page ?? 1),
    q: query.q as string | undefined
});
