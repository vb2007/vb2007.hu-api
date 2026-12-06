import express from "express";
import fs from "fs";
import { get } from "lodash";

import {
    UserUpload,
    deleteUploadById,
    updateUploadById,
    createUserUpload,
    findUploadsByUser,
    getUploadAccessById,
    UploadVisibility
} from "../database/userUploads";
import { Responses } from "../constants/responses";
import { ALLOWED_UPLOAD_TYPES } from "../constants/uploads";
import {
    discardUpload,
    findInvalidUploadListParam,
    hasValidUploadSignature,
    isUploadFileName,
    isUploadVisibility,
    toRfc5987FileName,
    toUploadListOptions,
    toUploadPagination,
    toUploadResponse
} from "../helpers/userUploads";
import {
    calculateUploadUsage,
    findUploadLimitRejection,
    getUploadDefaults
} from "../helpers/uploadQuota";
import { getUserUploadQuota } from "../database/users";
import { withLock } from "../helpers/lock";
import { untrackUploadInFlight } from "../helpers/partialUploads";
import { UPLOADS_PER_ACCOUNT } from "../constants/limits";
import { isStillAuthenticatedWith } from "../middlewares";

const uploadPathRegex: RegExp = /^\/useruploads\/([0-9a-f]{24})\/([0-9a-f]{24})(\.[a-z0-9]+)$/;

export const checkUploadAccess = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const originalUri: string = req.get("X-Original-URI") ?? "";
        const uploadPath: string = originalUri.split("?")[0];
        const match: RegExpMatchArray | null = uploadPath.match(uploadPathRegex);

        if (!match) {
            return res.sendStatus(403);
        }

        const [, userId, uploadId, extension] = match;
        const upload = await getUploadAccessById(uploadId);

        if (!upload || upload.uploadedBy.toString() !== userId || upload.extension !== extension) {
            return res.sendStatus(403);
        }

        const visibility: string = upload.visibility ?? "private";
        const query: URLSearchParams = new URLSearchParams(
            originalUri.slice(uploadPath.length + 1)
        );

        if (visibility !== "public" && !hasValidUploadSignature(uploadPath, query)) {
            return res.sendStatus(403);
        }

        res.set({
            "X-Upload-Visibility": visibility,
            "X-Upload-Filename": toRfc5987FileName(upload.originalFileName)
        });

        return res.sendStatus(204);
    } catch (error) {
        return next(error);
    }
};

export const getUploadDetails = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const userUpload = get(req, "upload") as UserUpload;

        return res.status(200).json({ upload: toUploadResponse(userUpload) });
    } catch (error) {
        return next(error);
    }
};

export const getUploadUsage = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const userId: string = get(req, "identity._id");
        const [user, { usedBytes, count, byCategory }, defaults] = await Promise.all([
            getUserUploadQuota(userId),
            calculateUploadUsage(userId),
            getUploadDefaults()
        ]);

        return res.status(200).json({
            usedBytes,
            quotaBytes: user?.uploadQuotaBytes ?? defaults.defaultUploadQuotaBytes,
            count,
            maxCount: UPLOADS_PER_ACCOUNT,
            maxFileSizeBytes: user?.uploadMaxFileSizeBytes ?? defaults.maxFileSizeBytes,
            allowedTypes: ALLOWED_UPLOAD_TYPES,
            byCategory
        });
    } catch (error) {
        return next(error);
    }
};

const rollBackUpload = async (
    filePath: string,
    uploadId: string,
    userId: string
): Promise<void> => {
    try {
        await deleteUploadById(uploadId);
        await discardUpload(userId, filePath);
    } catch (error) {
        console.error(error);
    }
};

export const uploadFile = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: Responses.UserUploads.noFileProvided });
        }

        const visibility: unknown = req.body.visibility ?? "private";
        const userId: string = get(req, "identity._id");

        if (!isUploadVisibility(visibility)) {
            await discardUpload(userId, req.file.path);
            return res.status(400).json({ error: Responses.UserUploads.invalidVisibility });
        }

        const originalFileName: string = req.file.originalname.trim();

        if (!isUploadFileName(originalFileName)) {
            await discardUpload(userId, req.file.path);
            return res.status(400).json({ error: Responses.UserUploads.invalidFileName });
        }

        const { rejection, uploadRecord } = await withLock(String(userId), async () => {
            const limitRejection = await findUploadLimitRejection(userId, req.file.size, 1);

            if (limitRejection) {
                return { rejection: limitRejection };
            }

            untrackUploadInFlight(req);

            return {
                uploadRecord: await createUserUpload({
                    id: req.uploadId,
                    originalFileName,
                    uploadedBy: userId,
                    storedFileName: req.file.filename,
                    filePath: req.file.path,
                    extension: req.uploadType.extension,
                    fileSize: req.file.size,
                    mimeType: req.uploadType.mimeType,
                    visibility
                })
            };
        });

        if (!(await isStillAuthenticatedWith(req, "uploads:write"))) {
            await rollBackUpload(req.file.path, req.uploadId, userId);
            return res.status(403).json({ error: Responses.notLoggedIn });
        }

        const finalRejection = rejection ?? (await findUploadLimitRejection(userId));

        if (finalRejection) {
            await rollBackUpload(req.file.path, req.uploadId, userId);
            return res.status(finalRejection.status).json({ error: finalRejection.error });
        }

        return res.status(201).json({
            message: Responses.UserUploads.uploadSuccess,
            upload: toUploadResponse(uploadRecord)
        });
    } catch (error) {
        await rollBackUpload(req.file.path, req.uploadId, get(req, "identity._id"));
        return next(error);
    }
};

export const updateUpload = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const userUpload = get(req, "upload") as UserUpload;
        const { originalFileName, visibility } = req.body ?? {};

        if (originalFileName === undefined && visibility === undefined) {
            return res.status(400).json({ error: Responses.UserUploads.nothingToUpdate });
        }

        const values: {
            originalFileName?: string;
            visibility?: UploadVisibility;
            updatedOn: Date;
        } = { updatedOn: new Date() };

        if (originalFileName !== undefined) {
            const fileName: unknown =
                typeof originalFileName === "string" ? originalFileName.trim() : originalFileName;

            if (!isUploadFileName(fileName)) {
                return res.status(400).json({ error: Responses.UserUploads.invalidFileName });
            }

            values.originalFileName = fileName;
        }

        if (visibility !== undefined) {
            if (!isUploadVisibility(visibility)) {
                return res.status(400).json({ error: Responses.UserUploads.invalidVisibility });
            }

            values.visibility = visibility;
        }

        const updatedUpload = await updateUploadById(userUpload.id, values);

        return res.status(200).json({
            message: Responses.UserUploads.uploadUpdatedSuccess,
            upload: toUploadResponse(updatedUpload)
        });
    } catch (error) {
        return next(error);
    }
};

export const deleteUpload = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const userUpload = get(req, "upload") as UserUpload;

        try {
            await fs.promises.unlink(userUpload.filePath);
        } catch (error) {
            if (error.code !== "ENOENT") {
                return next(error);
            }
        }

        await deleteUploadById(userUpload.id);

        return res.status(200).json({
            message: Responses.UserUploads.uploadDeletedSuccess,
            upload: { id: userUpload.id }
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
        const userId: string = get(req, "identity._id");

        const [uploads, total] = await findUploadsByUser(userId, options);

        return res.status(200).json({
            uploads: uploads.map(toUploadResponse),
            pagination: toUploadPagination(options, total)
        });
    } catch (error) {
        return next(error);
    }
};
