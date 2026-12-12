import express from "express";
import fs from "fs";
import path from "path";

import { CHUNKED_UPLOAD_METADATA_MAX_LENGTH } from "../constants/limits";
import { objectIdPattern } from "./prisma";
import { userUploadDir } from "./userUploads";

export const TUS_VERSION: string = "1.0.0";

export const CHUNK_CONTENT_TYPE: string = "application/offset+octet-stream";

export interface ChunkedUploadInfo {
    fileName: string;
    visibility: string;
    length: number;
}

export interface ChunkedUpload extends ChunkedUploadInfo {
    id: string;
    offset: number;
}

const base64Pattern: RegExp = /^[A-Za-z0-9+/]*={0,2}$/;

const infoSuffix: string = "~chunked.json";

const utf8: TextDecoder = new TextDecoder("utf-8", { fatal: true });

const writingUploads: Set<string> = new Set();

export const chunkedDataName = (uploadId: string): string => `${uploadId}~chunked`;

const chunkedInfoName = (uploadId: string): string => `${uploadId}${infoSuffix}`;

export const chunkedDataPath = (userId: string, uploadId: string): string =>
    path.join(userUploadDir(userId), chunkedDataName(uploadId));

const chunkedInfoPath = (userId: string, uploadId: string): string =>
    path.join(userUploadDir(userId), chunkedInfoName(uploadId));

export const isUploadId = (value: unknown): value is string =>
    typeof value === "string" && objectIdPattern.test(value);

export const parseByteCount = (value: string | undefined): number | undefined => {
    if (value === undefined || !/^\d{1,16}$/.test(value)) {
        return undefined;
    }

    const bytes: number = Number(value);

    return Number.isSafeInteger(bytes) ? bytes : undefined;
};

const decodeBase64 = (value: string): string | undefined => {
    if (!base64Pattern.test(value)) {
        return undefined;
    }

    try {
        return utf8.decode(Buffer.from(value, "base64"));
    } catch {
        return undefined;
    }
};

export const parseUploadMetadata = (header: string): Map<string, string> | undefined => {
    const metadata: Map<string, string> = new Map();

    if (header === "") {
        return metadata;
    }

    if (header.length > CHUNKED_UPLOAD_METADATA_MAX_LENGTH) {
        return undefined;
    }

    for (const pair of header.split(",")) {
        const [key, value = "", ...rest] = pair.trim().split(" ");
        const decoded: string | undefined = decodeBase64(value);

        if (!key || rest.length > 0 || metadata.has(key) || decoded === undefined) {
            return undefined;
        }

        metadata.set(key, decoded);
    }

    return metadata;
};

export const isChunkContentType = (req: express.Request): boolean =>
    (req.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase() === CHUNK_CONTENT_TYPE;

export const startWriting = (uploadId: string): boolean => {
    if (writingUploads.has(uploadId)) {
        return false;
    }

    writingUploads.add(uploadId);
    return true;
};

export const stopWriting = (uploadId: string): void => {
    writingUploads.delete(uploadId);
};

export const countChunkedUploads = async (userId: string): Promise<number> => {
    const fileNames: string[] = await fs.promises
        .readdir(userUploadDir(userId))
        .catch((): string[] => []);

    return fileNames.filter((fileName: string): boolean => fileName.endsWith(infoSuffix)).length;
};

export const createChunkedUploadFiles = async (
    userId: string,
    uploadId: string,
    info: ChunkedUploadInfo
): Promise<void> => {
    await fs.promises.mkdir(userUploadDir(userId), { recursive: true });
    await fs.promises.writeFile(chunkedDataPath(userId, uploadId), "", { flag: "wx" });
    await fs.promises.writeFile(chunkedInfoPath(userId, uploadId), JSON.stringify(info), {
        flag: "wx"
    });
};

const isChunkedUploadInfo = (value: any): value is ChunkedUploadInfo =>
    typeof value?.fileName === "string" &&
    typeof value.visibility === "string" &&
    Number.isSafeInteger(value.length);

export const findChunkedUpload = async (
    userId: string,
    uploadId: string
): Promise<ChunkedUpload | undefined> => {
    try {
        const [info, stats] = await Promise.all([
            fs.promises.readFile(chunkedInfoPath(userId, uploadId), "utf8"),
            fs.promises.stat(chunkedDataPath(userId, uploadId))
        ]);
        const parsed: unknown = JSON.parse(info);

        return isChunkedUploadInfo(parsed)
            ? { ...parsed, id: uploadId, offset: stats.size }
            : undefined;
    } catch (error) {
        if (error.code === "ENOENT" || error instanceof SyntaxError) {
            return undefined;
        }

        throw error;
    }
};

export const touchChunkedUpload = (userId: string, uploadId: string): Promise<void> => {
    const now: Date = new Date();

    return fs.promises.utimes(chunkedInfoPath(userId, uploadId), now, now);
};

export const removeChunkedUploadInfo = (userId: string, uploadId: string): Promise<void> =>
    fs.promises.rm(chunkedInfoPath(userId, uploadId), { force: true });

export const removeChunkedUpload = async (userId: string, uploadId: string): Promise<void> => {
    await removeChunkedUploadInfo(userId, uploadId);
    await fs.promises.rm(chunkedDataPath(userId, uploadId), { force: true });
};
