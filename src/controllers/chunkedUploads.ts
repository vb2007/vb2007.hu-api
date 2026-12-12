import express from "express";
import fs from "fs";
import { pipeline } from "stream/promises";
import { get } from "lodash";

import { CHUNKED_UPLOAD_CHUNK_MAX_BYTES, CHUNKED_UPLOADS_PER_ACCOUNT } from "../constants/limits";
import { Responses } from "../constants/responses";
import {
    TUS_VERSION,
    ChunkedUpload,
    chunkedDataName,
    chunkedDataPath,
    countChunkedUploads,
    createChunkedUploadFiles,
    findChunkedUpload,
    isChunkContentType,
    isUploadId,
    parseByteCount,
    parseUploadMetadata,
    removeChunkedUpload,
    removeChunkedUploadInfo,
    startWriting,
    stopWriting,
    touchChunkedUpload
} from "../helpers/chunkedUploads";
import { getUploadById } from "../database/userUploads";
import { withLock } from "../helpers/lock";
import { newObjectId } from "../helpers/prisma";
import { trackUploadInFlight, untrackUploadInFlightOnClose } from "../helpers/partialUploads";
import { answerAndClose } from "../helpers/requestBody";
import { findUploadLimitRejection, getMaxFileSizeBytes } from "../helpers/uploadQuota";
import { isUploadFileName, isUploadVisibility, userUploadDir } from "../helpers/userUploads";

export const requireTusVersion = (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    res.set("Tus-Resumable", TUS_VERSION);

    if (req.get("Tus-Resumable") !== TUS_VERSION) {
        res.set("Tus-Version", TUS_VERSION);
        return answerAndClose(res, 412, Responses.UserUploads.unsupportedTusVersion);
    }

    return next();
};

const findOwnChunkedUpload = (req: express.Request): Promise<ChunkedUpload | undefined> =>
    isUploadId(req.params.id)
        ? findChunkedUpload(get(req, "identity._id"), req.params.id)
        : Promise.resolve(undefined);

const findFinishedUpload = async (req: express.Request) => {
    if (!isUploadId(req.params.id)) {
        return undefined;
    }

    const upload = await getUploadById(req.params.id);

    return upload?.uploadedBy.toString() === String(get(req, "identity._id")) ? upload : undefined;
};

export const createChunkedUpload = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const userId: string = get(req, "identity._id");
        const length: number | undefined = parseByteCount(req.get("Upload-Length"));

        if (!length) {
            return answerAndClose(res, 400, Responses.UserUploads.invalidUploadLength);
        }

        const metadata: Map<string, string> | undefined = parseUploadMetadata(
            req.get("Upload-Metadata") ?? ""
        );

        if (!metadata) {
            return answerAndClose(res, 400, Responses.UserUploads.invalidUploadMetadata);
        }

        const fileName: string | undefined = metadata.get("filename")?.trim();

        if (!isUploadFileName(fileName)) {
            return answerAndClose(res, 400, Responses.UserUploads.invalidFileName);
        }

        const visibility: string = metadata.get("visibility") ?? "private";

        if (!isUploadVisibility(visibility)) {
            return answerAndClose(res, 400, Responses.UserUploads.invalidVisibility);
        }

        const maxFileSizeBytes: number = await getMaxFileSizeBytes(userId);

        if (length > maxFileSizeBytes) {
            return answerAndClose(res, 413, Responses.UserUploads.uploadTooLarge(maxFileSizeBytes));
        }

        const uploadId: string = newObjectId();

        const rejection = await withLock(`chunked:${userId}`, async () => {
            if ((await countChunkedUploads(userId)) >= CHUNKED_UPLOADS_PER_ACCOUNT) {
                return { status: 409, error: Responses.UserUploads.tooManyChunkedUploads };
            }

            const limitRejection = await findUploadLimitRejection(userId, length, 1);

            if (limitRejection) {
                return limitRejection;
            }

            await createChunkedUploadFiles(userId, uploadId, { fileName, visibility, length });
            return undefined;
        });

        if (rejection) {
            return answerAndClose(res, rejection.status, rejection.error);
        }

        res.set({ Location: `/upload/chunked/${uploadId}`, "Upload-Offset": "0" });

        return res.status(201).json({ id: uploadId });
    } catch (error) {
        return next(error);
    }
};

export const getChunkedUpload = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const chunkedUpload: ChunkedUpload | undefined = await findOwnChunkedUpload(req);
        const finished = chunkedUpload ? undefined : await findFinishedUpload(req);

        if (!chunkedUpload && !finished) {
            return res.status(404).json({ error: Responses.UserUploads.chunkedUploadNotFound });
        }

        res.set({
            "Upload-Offset": String(chunkedUpload?.offset ?? finished.fileSize),
            "Upload-Length": String(chunkedUpload?.length ?? finished.fileSize),
            "Cache-Control": "no-store"
        });

        return res.status(200).end();
    } catch (error) {
        return next(error);
    }
};

export const deleteChunkedUpload = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const chunkedUpload: ChunkedUpload | undefined = await findOwnChunkedUpload(req);

        if (!chunkedUpload) {
            return res.status(404).json({ error: Responses.UserUploads.chunkedUploadNotFound });
        }

        if (!startWriting(chunkedUpload.id)) {
            return answerAndClose(res, 423, Responses.UserUploads.chunkedUploadBusy);
        }

        try {
            await removeChunkedUpload(get(req, "identity._id"), chunkedUpload.id);
        } finally {
            stopWriting(chunkedUpload.id);
        }

        return res.status(204).end();
    } catch (error) {
        return next(error);
    }
};

const findChunkRejection = async (
    req: express.Request,
    chunkedUpload: ChunkedUpload
): Promise<{ status: number; error: string } | undefined> => {
    if (!isChunkContentType(req)) {
        return { status: 415, error: Responses.UserUploads.invalidChunkContentType };
    }

    const offset: number | undefined = parseByteCount(req.get("Upload-Offset"));

    if (offset === undefined) {
        return { status: 400, error: Responses.UserUploads.invalidUploadOffset };
    }

    if (offset !== chunkedUpload.offset) {
        return { status: 409, error: Responses.UserUploads.uploadOffsetMismatch };
    }

    const chunkBytes: number | undefined = parseByteCount(req.get("Content-Length"));

    if (chunkBytes === undefined) {
        return { status: 411, error: Responses.UserUploads.chunkLengthRequired };
    }

    if (chunkBytes > CHUNKED_UPLOAD_CHUNK_MAX_BYTES) {
        return {
            status: 413,
            error: Responses.UserUploads.chunkTooLarge(CHUNKED_UPLOAD_CHUNK_MAX_BYTES)
        };
    }

    if (chunkedUpload.offset + chunkBytes > chunkedUpload.length) {
        return { status: 413, error: Responses.UserUploads.chunkBeyondUploadLength };
    }

    return undefined;
};

export const appendChunk = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    const userId: string = get(req, "identity._id");
    const uploadId: string = req.params.id;
    let isWriting: boolean = false;

    try {
        const chunkedUpload: ChunkedUpload | undefined = await findOwnChunkedUpload(req);

        if (!chunkedUpload) {
            return answerAndClose(res, 404, Responses.UserUploads.chunkedUploadNotFound);
        }

        isWriting = startWriting(uploadId);

        if (!isWriting) {
            return answerAndClose(res, 423, Responses.UserUploads.chunkedUploadBusy);
        }

        const current: ChunkedUpload | undefined = await findChunkedUpload(userId, uploadId);

        if (!current) {
            return answerAndClose(res, 404, Responses.UserUploads.chunkedUploadNotFound);
        }

        const maxFileSizeBytes: number = await getMaxFileSizeBytes(userId);

        if (current.length > maxFileSizeBytes) {
            await removeChunkedUpload(userId, uploadId);
            return answerAndClose(res, 413, Responses.UserUploads.uploadTooLarge(maxFileSizeBytes));
        }

        const rejection = await findChunkRejection(req, current);

        if (rejection) {
            return answerAndClose(res, rejection.status, rejection.error);
        }

        await touchChunkedUpload(userId, uploadId);

        const output: fs.WriteStream = fs.createWriteStream(chunkedDataPath(userId, uploadId), {
            flags: "r+",
            start: current.offset
        });

        try {
            await pipeline(req, output);
        } catch (error) {
            if (req.socket.destroyed) {
                return;
            }

            throw error;
        }

        const offset: number = current.offset + output.bytesWritten;

        res.set({ "Upload-Offset": String(offset), "Cache-Control": "no-store" });

        if (offset < current.length) {
            return res.status(204).end();
        }

        await removeChunkedUploadInfo(userId, uploadId);

        req.uploadId = uploadId;
        req.body = { visibility: current.visibility };
        req.file = {
            path: chunkedDataPath(userId, uploadId),
            destination: userUploadDir(userId),
            filename: chunkedDataName(uploadId),
            originalname: current.fileName,
            size: offset
        } as Express.Multer.File;

        trackUploadInFlight(req);
        untrackUploadInFlightOnClose(req);

        return next();
    } catch (error) {
        return next(error);
    } finally {
        if (isWriting) {
            stopWriting(uploadId);
        }
    }
};
