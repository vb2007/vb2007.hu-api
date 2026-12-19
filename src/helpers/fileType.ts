import fs from "fs";
import path from "path";

import { ALLOWED_UPLOAD_TYPES, AllowedUploadType } from "../constants/uploads";
import { UPLOAD_JSON_VALIDATION_MAX_BYTES } from "../constants/limits";

const detectedMimeAliases: Record<string, string> = {
    "image/apng": "image/png",
    "audio/x-flac": "audio/flac",
    "audio/x-wav": "audio/wav",
    "audio/x-m4a": "audio/mp4",
    "audio/ogg; codecs=opus": "audio/ogg",
    "image/heif": "image/heic",
    "image/heic-sequence": "image/heic",
    "image/heif-sequence": "image/heic"
};

const textExtensions: string[] = [".txt", ".md", ".csv", ".json"];

const rejectedDetectedExtensions: string[] = ["mp1", "mp2"];

const textCheckedDetectedExtensions: string[] = ["mp3", "aac"];

const findByMimeType = (mimeType: string): AllowedUploadType | undefined =>
    ALLOWED_UPLOAD_TYPES.find((type) => type.mimeType === mimeType);

const findByExtension = (extension: string): AllowedUploadType | undefined =>
    ALLOWED_UPLOAD_TYPES.find((type) => type.extension === extension);

const hasTextExtension = (originalFileName: string): boolean =>
    textExtensions.includes(path.extname(originalFileName).toLowerCase());

const isValidJson = (content: Buffer): boolean => {
    try {
        JSON.parse(new TextDecoder().decode(content));
        return true;
    } catch {
        return false;
    }
};

const isUtf8WithoutNul = async (filePath: string): Promise<boolean> => {
    const decoder: TextDecoder = new TextDecoder("utf-8", { fatal: true });

    try {
        for await (const chunk of fs.createReadStream(filePath)) {
            if (chunk.includes(0)) {
                return false;
            }
            decoder.decode(chunk, { stream: true });
        }
        decoder.decode();
        return true;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ERR_ENCODING_INVALID_ENCODED_DATA") {
            return false;
        }
        throw error;
    }
};

const isValidText = async (filePath: string, extension: string): Promise<boolean> =>
    (await isUtf8WithoutNul(filePath)) &&
    (extension !== ".json" || isValidJson(await fs.promises.readFile(filePath)));

const isOverJsonValidationLimit = async (filePath: string, extension: string): Promise<boolean> =>
    extension === ".json" &&
    (await fs.promises.stat(filePath)).size > UPLOAD_JSON_VALIDATION_MAX_BYTES;

const detectTextType = async (
    filePath: string,
    originalFileName: string
): Promise<AllowedUploadType | undefined> => {
    const extension: string = path.extname(originalFileName).toLowerCase();

    if (
        !textExtensions.includes(extension) ||
        (await isOverJsonValidationLimit(filePath, extension))
    ) {
        return undefined;
    }

    return (await isValidText(filePath, extension)) ? findByExtension(extension) : undefined;
};

export const detectUploadType = async (
    filePath: string,
    originalFileName: string
): Promise<AllowedUploadType | undefined> => {
    const textType: AllowedUploadType | undefined = await detectTextType(
        filePath,
        originalFileName
    );

    if (textType) {
        return textType;
    }

    const { fileTypeFromFile } = await import("file-type");
    const detected = await fileTypeFromFile(filePath);

    if (
        !detected ||
        rejectedDetectedExtensions.includes(detected.ext) ||
        (textCheckedDetectedExtensions.includes(detected.ext) && hasTextExtension(originalFileName))
    ) {
        return undefined;
    }

    return findByMimeType(detectedMimeAliases[detected.mime] ?? detected.mime);
};
