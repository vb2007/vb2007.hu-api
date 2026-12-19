import http from "http";
import multer from "multer";

import type { DocsModule } from "../openapi";
import {
    apiKeyForbiddenResponse,
    apiKeyResponses,
    errorResponse,
    listQueryParameter,
    objectIdParameter
} from "../components";
import { Responses } from "../../constants/responses";
import { ALLOWED_UPLOAD_TYPES, UPLOAD_CATEGORIES } from "../../constants/uploads";
import {
    CHUNKED_UPLOAD_CHUNK_MAX_BYTES,
    CHUNKED_UPLOAD_METADATA_MAX_LENGTH,
    CHUNKED_UPLOAD_MIN_AGE_MS,
    CHUNKED_UPLOADS_PER_ACCOUNT,
    LIST_MAX_LIMIT,
    LIST_QUERY_MAX_LENGTH,
    UPLOAD_FILE_NAME_MAX_LENGTH,
    UPLOAD_FILE_NAME_MIN_LENGTH,
    UPLOAD_JSON_VALIDATION_MAX_BYTES,
    UPLOAD_MULTIPART_OVERHEAD_BYTES,
    UPLOAD_URL_TTL_SECONDS,
    UPLOADS_PER_ACCOUNT
} from "../../constants/limits";
import { sortOrders, uploadSortFields, uploadVisibilities } from "../../database/userUploads";
import { fileTooLargeError, maxFileSizeBytes, uploadTooLargeError } from "../../helpers/multer";
import { defaultUploadQuotaBytes } from "../../helpers/uploadQuota";

const tag: string = "Uploads";

const readSecurity = [{ session: [] as string[] }, { apiKey: ["uploads:read"] }];

const writeSecurity = [{ session: [] as string[] }, { apiKey: ["uploads:write"] }];

const uploadRef = { $ref: "#/components/schemas/Upload" };

const exampleUpload = {
    id: "6b033f6a9ebe0cbc91f9d5fe",
    originalFileName: "notes.txt",
    extension: ".txt",
    mimeType: "text/plain",
    fileSize: 11,
    visibility: "private",
    url: "https://cdn.vb2007.hu/useruploads/6b033f6a9ebe0cbc91f9d5fd/6b033f6a9ebe0cbc91f9d5fe.txt?expires=1795378554&sig=hD1it_L4jb4G0nLJbu0iVGTU9Eb4VwZdnuDBejWdMPs",
    uploadedOn: "2026-11-22T19:15:54.713Z",
    updatedOn: "2026-11-22T19:15:54.713Z"
};

const uploadIdParameter = objectIdParameter("The upload's ID.", exampleUpload.id);

const ownerAnswers = (scope: string) => ({
    "400": errorResponse("The ID isn't 24 hex characters.", Responses.Database.invalidIdFormat),
    "403": apiKeyForbiddenResponse(scope, Responses.notAuthorized),
    "404": errorResponse("There is no upload with this ID.", Responses.UserUploads.uploadNotFound)
});

const ownerCheck: string =
    "Only the upload's owner may do this; the superuser passes too (with an API key, only one that also has `admin:write`). Anyone else gets `403`.";

const multipartErrors: string[] = [
    "LIMIT_FIELD_COUNT",
    "LIMIT_FILE_COUNT",
    "LIMIT_UNEXPECTED_FILE",
    "MISSING_FIELD_NAME",
    "LIMIT_FIELD_VALUE",
    "LIMIT_PART_COUNT"
].map((code: string): string => new multer.MulterError(code as multer.ErrorCode).message);

const multipartParserErrors: string[] = [
    "Malformed part header",
    "Unexpected end of form",
    "Multipart: Boundary not found",
    "Unsupported content type: multipart/mixed; boundary=XB"
];

const maxFileSizeMb: number = maxFileSizeBytes / 1024 / 1024;

const forbiddenText = {
    "text/plain": { schema: { type: "string", const: http.STATUS_CODES[403] } }
};

export const tags: DocsModule["tags"] = [
    {
        name: tag,
        description: `File uploads, served from the cdn. Public uploads are served at their plain URL, private ones only at a signed URL that works for ${UPLOAD_URL_TTL_SECONDS / 60} minutes. Public uploads are discoverable, not unlisted: upload and user ids are MongoDB ObjectIds (mostly creation time plus a counter, shared by both), so anyone can find other public uploads and their file names, other users' included.`
    }
];

export const components: DocsModule["components"] = {
    schemas: {
        Upload: {
            type: "object",
            required: [
                "id",
                "originalFileName",
                "extension",
                "mimeType",
                "fileSize",
                "visibility",
                "url",
                "uploadedOn",
                "updatedOn"
            ],
            properties: {
                id: { type: "string", pattern: "^[0-9a-f]{24}$" },
                originalFileName: { type: "string" },
                extension: {
                    type: "string",
                    description: `Set from the detected type, not from the file name, for uploads made now: one of ${ALLOWED_UPLOAD_TYPES.map(({ extension }) => `\`${extension}\``).join(", ")}. Older records can hold other values.`
                },
                mimeType: {
                    type: "string",
                    description:
                        "The detected type, one of `allowedTypes` in the usage, for uploads made now; older records can hold other values."
                },
                fileSize: { type: "integer", minimum: 0, description: "In bytes." },
                visibility: { type: "string", enum: [...uploadVisibilities] },
                url: {
                    type: "string",
                    format: "uri",
                    description: `The file on the cdn: the plain URL for a public upload, a URL signed for ${UPLOAD_URL_TTL_SECONDS / 60} minutes (\`?expires=<unix seconds>&sig=…\`) for a private one. A signed URL can't be revoked before it expires except by deleting the upload. A public upload's URL can be found by anyone (see the tag description).`
                },
                uploadedOn: { type: ["string", "null"], format: "date-time" },
                updatedOn: { type: ["string", "null"], format: "date-time" }
            },
            example: exampleUpload
        },
        UploadUsage: {
            type: "object",
            required: [
                "usedBytes",
                "quotaBytes",
                "count",
                "maxCount",
                "maxFileSizeBytes",
                "allowedTypes",
                "byCategory"
            ],
            properties: {
                usedBytes: { type: "integer", minimum: 0 },
                quotaBytes: {
                    type: "integer",
                    minimum: 0,
                    description: `The account's storage quota: its own quota if one was set for it, otherwise the site's default quota, ${defaultUploadQuotaBytes} bytes from \`UPLOAD_USER_QUOTA_MB\` unless the superuser changed it.`
                },
                count: { type: "integer", minimum: 0, description: "The number of uploads." },
                maxCount: {
                    type: "integer",
                    minimum: 1,
                    const: UPLOADS_PER_ACCOUNT,
                    description: "The most uploads an account can have."
                },
                maxFileSizeBytes: {
                    type: "integer",
                    minimum: 1,
                    description: `The largest file one of the account's uploads takes: the account's own limit if one was set, above or below the default, otherwise the default, ${maxFileSizeBytes} bytes from \`UPLOAD_MAX_FILESIZE\` unless the superuser changed it.`
                },
                allowedTypes: {
                    type: "array",
                    items: {
                        type: "object",
                        required: ["mimeType", "extension", "category"],
                        properties: {
                            mimeType: { type: "string" },
                            extension: { type: "string" },
                            category: { type: "string", enum: [...UPLOAD_CATEGORIES] }
                        }
                    }
                },
                byCategory: {
                    type: "array",
                    description: "One entry per category, in this order, zero when empty.",
                    items: {
                        type: "object",
                        required: ["category", "bytes", "count"],
                        properties: {
                            category: { type: "string", enum: [...UPLOAD_CATEGORIES] },
                            bytes: { type: "integer", minimum: 0 },
                            count: { type: "integer", minimum: 0 }
                        }
                    }
                }
            },
            example: {
                usedBytes: 11,
                quotaBytes: defaultUploadQuotaBytes,
                count: 1,
                maxCount: UPLOADS_PER_ACCOUNT,
                maxFileSizeBytes,
                allowedTypes: ALLOWED_UPLOAD_TYPES,
                byCategory: UPLOAD_CATEGORIES.map((category) => ({
                    category,
                    bytes: category === "document" ? 11 : 0,
                    count: category === "document" ? 1 : 0
                }))
            }
        },
        UploadList: {
            type: "object",
            required: ["uploads", "pagination"],
            properties: {
                uploads: { type: "array", items: uploadRef },
                pagination: {
                    type: "object",
                    required: ["limit", "page", "total", "pages", "sortBy", "sortOrder"],
                    properties: {
                        limit: { type: "integer" },
                        page: { type: "integer" },
                        total: {
                            type: "integer",
                            description: "Uploads matching the filters, on every page."
                        },
                        pages: { type: "integer" },
                        sortBy: { type: "string", enum: [...uploadSortFields] },
                        sortOrder: { type: "string", enum: [...sortOrders] }
                    }
                }
            },
            example: {
                uploads: [exampleUpload],
                pagination: {
                    limit: 20,
                    page: 1,
                    total: 1,
                    pages: 1,
                    sortBy: "uploadedOn",
                    sortOrder: "desc"
                }
            }
        },
        UploadAnswer: {
            type: "object",
            required: ["message", "upload"],
            properties: { message: { type: "string" }, upload: uploadRef }
        }
    }
};

const uploadAnswer = (description: string, message: string) => ({
    description,
    content: {
        "application/json": {
            schema: { $ref: "#/components/schemas/UploadAnswer" },
            example: { message, upload: exampleUpload }
        }
    }
});

const tusHeader = (name: string, description: string, required: boolean = true) => ({
    name,
    in: "header",
    required,
    description,
    schema: { type: "string" }
});

const tusResumableHeader = tusHeader(
    "Tus-Resumable",
    "Must be `1.0.0`, or the request answers `412`."
);

const chunkedIdParameter = objectIdParameter(
    "The chunked upload's ID, from the `Location` header or `id` of its creation.",
    exampleUpload.id
);

const tusResponseHeaders = {
    "Tus-Resumable": { description: "Always `1.0.0`.", schema: { type: "string" } }
};

const offsetHeader = (description: string) => ({
    "Upload-Offset": { description, schema: { type: "integer" } }
});

const chunkedNotFound = errorResponse(
    "There is no such chunked upload for this caller: unknown, finished, deleted, expired, malformed ID or someone else's. A `HEAD` answer has no body.",
    Responses.UserUploads.chunkedUploadNotFound
);

const unsupportedTusVersion = {
    ...errorResponse(
        "`Tus-Resumable` is missing or isn't `1.0.0`.",
        Responses.UserUploads.unsupportedTusVersion
    ),
    headers: { "Tus-Version": { description: "`1.0.0`.", schema: { type: "string" } } }
};

export const paths: DocsModule["paths"] = {
    "/uploads/access": {
        get: {
            tags: [tag],
            summary: "Check access to an upload's file",
            description:
                "Used by the cdn's nginx (`auth_request`) on every request for a file under `/useruploads/`, to ask whether it may be served. A public upload is allowed at its plain URL (which holds no secret), with any query string. A private one only at a signed URL that hasn't expired. The answer has no JSON body.",
            security: [],
            parameters: [
                {
                    name: "X-Original-URI",
                    in: "header",
                    required: false,
                    description:
                        "The requested path and query on the cdn: `/useruploads/<userId>/<uploadId><ext>`, plus `?expires=<unix seconds>&sig=<signature>` for a private upload.",
                    schema: { type: "string" },
                    example: exampleUpload.url.replace("https://cdn.vb2007.hu", "")
                }
            ],
            responses: {
                "204": {
                    description: "The file may be served.",
                    headers: {
                        "X-Upload-Visibility": {
                            description: "The upload's visibility.",
                            schema: { type: "string", enum: [...uploadVisibilities] }
                        },
                        "X-Upload-Filename": {
                            description:
                                "The upload's file name, RFC 5987 encoded for `Content-Disposition`, e.g. `UTF-8''notes.txt`.",
                            schema: { type: "string" }
                        }
                    }
                },
                "403": {
                    description:
                        "The file may not be served: the header is missing or isn't an upload's path, there's no such upload in that folder with that extension, or the upload is private and the URL isn't signed, is signed for another path or has expired.",
                    content: forbiddenText
                },
                "500": { $ref: "#/components/responses/ServerError" }
            }
        }
    },
    "/uploads/usage": {
        get: {
            tags: [tag],
            summary: "Get storage usage",
            description:
                "Returns how much of their storage quota the caller's uploads use, by category, with the most uploads an account can have, the file size limit and the allowed file types.",
            security: readSecurity,
            responses: {
                "200": {
                    description: "The caller's usage.",
                    content: {
                        "application/json": {
                            schema: { $ref: "#/components/schemas/UploadUsage" }
                        }
                    }
                },
                "403": apiKeyForbiddenResponse("uploads:read"),
                ...apiKeyResponses
            }
        }
    },
    "/uploads": {
        get: {
            tags: [tag],
            summary: "List own uploads",
            description:
                "Lists the caller's uploads, a page at a time, optionally filtered by visibility and file name.",
            security: readSecurity,
            parameters: [
                listQueryParameter("limit", "Uploads per page.", {
                    type: "integer",
                    minimum: 1,
                    maximum: LIST_MAX_LIMIT,
                    default: 20
                }),
                listQueryParameter("page", "The page, from 1. A page past the last one is empty.", {
                    type: "integer",
                    minimum: 1,
                    maximum: Number.MAX_SAFE_INTEGER,
                    default: 1
                }),
                listQueryParameter(
                    "sortBy",
                    "The sort field. `originalFileName` sorts case-insensitively.",
                    { type: "string", enum: [...uploadSortFields], default: "uploadedOn" }
                ),
                listQueryParameter("sortOrder", "The sort direction.", {
                    type: "string",
                    enum: [...sortOrders],
                    default: "desc"
                }),
                listQueryParameter(
                    "visibility",
                    "Only uploads with this visibility; `private` also covers uploads stored without one.",
                    {
                        type: "string",
                        enum: [...uploadVisibilities]
                    }
                ),
                listQueryParameter(
                    "q",
                    "Only uploads whose file name contains this text, case-insensitively and literally. A NUL character is refused.",
                    { type: "string", maxLength: LIST_QUERY_MAX_LENGTH }
                )
            ],
            responses: {
                "200": {
                    description: "A page of the caller's uploads.",
                    content: {
                        "application/json": {
                            schema: { $ref: "#/components/schemas/UploadList" }
                        }
                    }
                },
                "400": errorResponse(
                    "A query parameter is invalid or given more than once; the first one found is named.",
                    ...["limit", "page", "sortBy", "sortOrder", "visibility", "q"].map(
                        Responses.invalidQuery
                    )
                ),
                "403": apiKeyForbiddenResponse("uploads:read"),
                ...apiKeyResponses
            }
        }
    },
    "/upload/{id}": {
        get: {
            tags: [tag],
            summary: "Get an upload",
            description: `Returns an upload, with a freshly signed URL when it's private. ${ownerCheck}`,
            security: readSecurity,
            parameters: [uploadIdParameter],
            responses: {
                "200": {
                    description: "The upload.",
                    content: {
                        "application/json": {
                            schema: {
                                type: "object",
                                required: ["upload"],
                                properties: { upload: uploadRef }
                            },
                            example: { upload: exampleUpload }
                        }
                    }
                },
                ...ownerAnswers("uploads:read"),
                ...apiKeyResponses
            }
        },
        patch: {
            tags: [tag],
            summary: "Rename an upload or change its visibility",
            description: `Changes the upload's file name, its visibility or both. The file and its path stay the same. Making an upload private stops its plain URL at once; making it public makes the file reachable and discoverable by anyone (see the tag description). ${ownerCheck}`,
            security: writeSecurity,
            parameters: [uploadIdParameter],
            requestBody: {
                required: true,
                content: {
                    "application/json": {
                        schema: {
                            type: "object",
                            anyOf: [
                                { required: ["originalFileName"] },
                                { required: ["visibility"] }
                            ],
                            properties: {
                                originalFileName: {
                                    type: "string",
                                    minLength: UPLOAD_FILE_NAME_MIN_LENGTH,
                                    maxLength: UPLOAD_FILE_NAME_MAX_LENGTH,
                                    description:
                                        "The new file name, trimmed first. No slashes or control characters."
                                },
                                visibility: { type: "string", enum: [...uploadVisibilities] }
                            }
                        },
                        example: { originalFileName: "notes.txt", visibility: "public" }
                    }
                }
            },
            responses: {
                "200": uploadAnswer(
                    "Updated: the upload as it is now.",
                    Responses.UserUploads.uploadUpdatedSuccess
                ),
                ...ownerAnswers("uploads:write"),
                "400": errorResponse(
                    "The ID, the body or a field is invalid, or neither field was sent (also for no body or a body that isn't JSON).",
                    Responses.Database.invalidIdFormat,
                    Responses.invalidJson,
                    Responses.UserUploads.nothingToUpdate,
                    Responses.UserUploads.invalidFileName,
                    Responses.UserUploads.invalidVisibility
                ),
                "413": { $ref: "#/components/responses/RequestTooLarge" },
                ...apiKeyResponses
            }
        },
        delete: {
            tags: [tag],
            summary: "Delete an upload",
            description: `Deletes the upload and its file. Its URLs, signed ones too, stop working at once. ${ownerCheck}`,
            security: writeSecurity,
            parameters: [uploadIdParameter],
            responses: {
                "200": {
                    description: "Deleted.",
                    content: {
                        "application/json": {
                            schema: {
                                type: "object",
                                required: ["message", "upload"],
                                properties: {
                                    message: { type: "string" },
                                    upload: {
                                        type: "object",
                                        required: ["id"],
                                        properties: { id: { type: "string" } }
                                    }
                                }
                            },
                            example: {
                                message: Responses.UserUploads.uploadDeletedSuccess,
                                upload: { id: exampleUpload.id }
                            }
                        }
                    }
                },
                ...ownerAnswers("uploads:write"),
                ...apiKeyResponses
            }
        }
    },
    "/upload/chunked": {
        post: {
            tags: [tag],
            summary: "Start a chunked upload",
            description: `Starts a resumable upload of one file, sent afterwards in chunks with \`PATCH /upload/chunked/{id}\`. It speaks the [tus 1.0.0](https://tus.io/protocols/resumable-upload) core protocol with the creation and termination extensions (not the deferred length, concatenation, expiration or checksum ones, and no \`OPTIONS\` discovery), so tus clients like tus-js-client and Uppy work with it, with the session cookie or an API key sent as headers.\n\nWhy it exists: behind Cloudflare, a request body is limited to 100 MB (Free and Pro plans), so \`POST /upload\` can't take a bigger file whatever the account's file size limit is, and the request never reaches the API. Chunks of at most ${CHUNKED_UPLOAD_CHUNK_MAX_BYTES / 1024 / 1024} MB each (32 MB or less is advisable) stay below it, and a broken connection costs only the current chunk.\n\nThe file's name and visibility go in \`Upload-Metadata\` (\`filename\`, required; \`visibility\`, \`public\` or \`private\`, default \`private\`), checked like \`POST /upload\` checks them. \`Upload-Length\` is the file's total size, from 1 byte up to the account's file size limit (the usage's \`maxFileSizeBytes\`) and the free storage quota. An account can have ${CHUNKED_UPLOADS_PER_ACCOUNT} unfinished chunked uploads at a time. Nothing is reserved: the quota and the upload count are checked again when the last chunk arrives, which also detects the file's type and stores it like \`POST /upload\` does.\n\nAn unfinished upload is removed after ${CHUNKED_UPLOAD_MIN_AGE_MS / 1000 / 60 / 60} hours without a chunk. It survives an API restart.`,
            security: writeSecurity,
            parameters: [
                tusResumableHeader,
                tusHeader("Upload-Length", "The file's size in bytes, from 1."),
                tusHeader(
                    "Upload-Metadata",
                    `Comma-separated \`key base64(value)\` pairs, like \`filename bW92aWUubWt2,visibility cHVibGlj\` (at most ${CHUNKED_UPLOAD_METADATA_MAX_LENGTH} characters, each key once, values UTF-8). \`filename\` is required, and trimmed it must be ${UPLOAD_FILE_NAME_MIN_LENGTH} character to ${UPLOAD_FILE_NAME_MAX_LENGTH} UTF-16 code units, without control characters or slashes.`
                )
            ],
            responses: {
                "201": {
                    description:
                        "Started. Send the chunks to the `Location`, from offset 0. The body repeats the ID.",
                    headers: {
                        ...tusResponseHeaders,
                        Location: {
                            description: "`/upload/chunked/<id>`, relative to the API's origin.",
                            schema: { type: "string" }
                        },
                        ...offsetHeader("Always `0`.")
                    },
                    content: {
                        "application/json": {
                            schema: {
                                type: "object",
                                required: ["id"],
                                properties: { id: { type: "string", pattern: "^[0-9a-f]{24}$" } }
                            },
                            example: { id: exampleUpload.id }
                        }
                    }
                },
                "400": errorResponse(
                    "A missing, zero or non-numeric `Upload-Length`, malformed `Upload-Metadata`, or an invalid file name or visibility in it.",
                    Responses.UserUploads.invalidUploadLength,
                    Responses.UserUploads.invalidUploadMetadata,
                    Responses.UserUploads.invalidFileName,
                    Responses.UserUploads.invalidVisibility
                ),
                "403": apiKeyForbiddenResponse("uploads:write"),
                "409": errorResponse(
                    `The caller already has ${CHUNKED_UPLOADS_PER_ACCOUNT} unfinished chunked uploads, or ${UPLOADS_PER_ACCOUNT} uploads, the most an account can have.`,
                    Responses.UserUploads.tooManyChunkedUploads,
                    Responses.UserUploads.tooManyUploads
                ),
                "412": unsupportedTusVersion,
                "413": errorResponse(
                    "The `Upload-Length` is over the account's file size limit (the example shows `UPLOAD_MAX_FILESIZE`'s), or the file would take the caller over their storage quota.",
                    uploadTooLargeError,
                    Responses.UserUploads.quotaExceeded
                ),
                ...apiKeyResponses
            }
        }
    },
    "/upload/chunked/{id}": {
        head: {
            tags: [tag],
            summary: "Get a chunked upload's offset",
            description:
                "Tells how many bytes of the file the API has stored, from the file on disk, so it is right even after a dropped connection or a restart. Resume with a `PATCH` at that offset.",
            security: writeSecurity,
            parameters: [chunkedIdParameter, tusResumableHeader],
            responses: {
                "200": {
                    description: "The offset and total length. The answer has no body.",
                    headers: {
                        ...tusResponseHeaders,
                        ...offsetHeader("Bytes stored so far."),
                        "Upload-Length": {
                            description: "The file's total size in bytes.",
                            schema: { type: "integer" }
                        },
                        "Cache-Control": { description: "`no-store`.", schema: { type: "string" } }
                    }
                },
                "403": apiKeyForbiddenResponse("uploads:write"),
                "404": chunkedNotFound,
                "412": unsupportedTusVersion,
                ...apiKeyResponses
            }
        },
        patch: {
            tags: [tag],
            summary: "Send a chunk of a chunked upload",
            description: `Appends the body to the file, starting at \`Upload-Offset\`, which must be the stored size (see \`HEAD\`). The body is at most ${CHUNKED_UPLOAD_CHUNK_MAX_BYTES / 1024 / 1024} MB and must have a \`Content-Length\`; a chunk over that, or going past the \`Upload-Length\`, is refused before its body is read (and closes the connection). A connection that drops mid-chunk keeps the bytes already stored: \`HEAD\` for the offset and go on from there. Only one request can write to an upload at a time (\`423\`).\n\nThe chunk that completes the file ends the upload like \`POST /upload\` does: the quota and upload count are checked, the file's type is detected (\`415\` removes the file), and the upload answers \`201\` with its record, with the same answers a \`POST /upload\` gives for those checks, and the \`403\` for a login that stopped holding. The upload's ID is the chunked upload's ID. Any other chunk answers \`204\`. A file size limit lowered meanwhile below the \`Upload-Length\` removes the upload with a \`413\`.`,
            security: writeSecurity,
            parameters: [
                chunkedIdParameter,
                tusResumableHeader,
                tusHeader("Upload-Offset", "The bytes stored so far, from `HEAD`."),
                tusHeader("Content-Type", "`application/offset+octet-stream`.")
            ],
            requestBody: {
                required: true,
                content: {
                    "application/offset+octet-stream": {
                        schema: { type: "string", contentMediaType: "application/octet-stream" }
                    }
                }
            },
            responses: {
                "201": {
                    ...uploadAnswer(
                        "The last chunk: the file is stored and this is its upload.",
                        Responses.UserUploads.uploadSuccess
                    ),
                    headers: { ...tusResponseHeaders, ...offsetHeader("The file's size.") }
                },
                "204": {
                    description: "The chunk is stored; more are needed.",
                    headers: {
                        ...tusResponseHeaders,
                        ...offsetHeader("The new offset: the bytes stored so far.")
                    }
                },
                "400": errorResponse(
                    "A missing or malformed `Upload-Offset`, or, with the last chunk, an invalid file name or visibility.",
                    Responses.UserUploads.invalidUploadOffset,
                    Responses.UserUploads.invalidFileName,
                    Responses.UserUploads.invalidVisibility
                ),
                "403": apiKeyForbiddenResponse("uploads:write"),
                "404": chunkedNotFound,
                "409": errorResponse(
                    "The `Upload-Offset` isn't the stored size, or, with the last chunk, the caller already has the most uploads an account can have.",
                    Responses.UserUploads.uploadOffsetMismatch,
                    Responses.UserUploads.tooManyUploads
                ),
                "411": errorResponse(
                    "The request has no `Content-Length`.",
                    Responses.UserUploads.chunkLengthRequired
                ),
                "412": unsupportedTusVersion,
                "413": errorResponse(
                    "The chunk is over the chunk limit or goes past the `Upload-Length`, the account's file size limit was lowered below it, or the finished file would take the caller over their storage quota.",
                    Responses.UserUploads.chunkTooLarge(CHUNKED_UPLOAD_CHUNK_MAX_BYTES),
                    Responses.UserUploads.chunkBeyondUploadLength,
                    uploadTooLargeError,
                    Responses.UserUploads.quotaExceeded
                ),
                "415": errorResponse(
                    "The `Content-Type` isn't `application/offset+octet-stream`, or the finished file is refused like `POST /upload` refuses it: its type isn't one of the allowed types (see the usage's `allowedTypes`), or it only looks like MPEG audio.",
                    Responses.UserUploads.invalidChunkContentType,
                    Responses.UserUploads.unsupportedFileType
                ),
                "423": errorResponse(
                    "Another request is writing to this chunked upload: try again.",
                    Responses.UserUploads.chunkedUploadBusy
                ),
                ...apiKeyResponses
            }
        },
        delete: {
            tags: [tag],
            summary: "Cancel a chunked upload",
            description:
                "Removes an unfinished chunked upload and the bytes stored for it (tus termination).",
            security: writeSecurity,
            parameters: [chunkedIdParameter, tusResumableHeader],
            responses: {
                "204": {
                    description: "Removed.",
                    headers: tusResponseHeaders
                },
                "403": apiKeyForbiddenResponse("uploads:write"),
                "404": chunkedNotFound,
                "412": unsupportedTusVersion,
                "423": errorResponse(
                    "Another request is writing to this chunked upload: try again.",
                    Responses.UserUploads.chunkedUploadBusy
                ),
                ...apiKeyResponses
            }
        }
    },
    "/upload": {
        post: {
            tags: [tag],
            summary: "Upload a file",
            description: `Stores one file for the caller. A file named \`.txt\`, \`.md\`, \`.csv\` or \`.json\` is stored as that text type when it's valid UTF-8 without NUL bytes (and, for \`.json\`, valid JSON of at most ${UPLOAD_JSON_VALIDATION_MAX_BYTES} bytes, since a larger one isn't read), even if it starts like a binary format (\`BMW…\` stays text, not a BMP image); otherwise its type is detected from its content, and the stored extension follows the detected type. Content that only looks like MPEG audio is refused with \`415\`: MP3 or AAC under a text name, and MPEG Layer I or II under any name. The upload's \`originalFileName\` is the file part's file name with its path (everything up to the last \`/\` or \`\\\`) stripped, so a slash is never refused (\`dir/name.png\` is stored as \`name.png\`), then trimmed; text types are detected from the trimmed name too. A name stripped to nothing (\`.\`, \`..\`, \`dir/\`) counts as no file (\`400\` \`noFileProvided\`). Like a rename's, the trimmed name must be at least ${UPLOAD_FILE_NAME_MIN_LENGTH} character and at most ${UPLOAD_FILE_NAME_MAX_LENGTH} UTF-16 code units, without control characters, or the upload answers \`400\` \`invalidFileName\` once the upload count, the quota and its type have been checked. An account can have at most ${UPLOADS_PER_ACCOUNT} uploads: one more answers \`409\`, checked before the quota.\n\nThe login check comes first, then the size: a \`Content-Length\` over the account's file size limit plus ${UPLOAD_MULTIPART_OVERHEAD_BYTES / 1024} KiB for the multipart framing answers \`413\` at once, and so does a streamed body once it passes that size or its file passes the limit. The limit is the usage's \`maxFileSizeBytes\`: the account's own limit if one was set, above or below the default, otherwise the default, ${maxFileSizeMb} MB from \`UPLOAD_MAX_FILESIZE\` unless the superuser changed it; the \`413\` messages name it in MB when it's a whole number of MB, otherwise in bytes. An answer sent before the body has fully arrived closes the connection (\`Connection: close\`). With \`Expect: 100-continue\`, \`100 Continue\` is sent once the API starts reading the body: the auth answers (\`401\`, \`403\`, \`429\`), the \`Content-Length\` \`413\` and a body that isn't multipart come without it, while the answers to the body's content (\`400\`, \`409\`, \`413\`, \`415\`, and the \`403\` for a login that stopped holding during the upload) follow it.\n\nThe login is checked again once the file is stored: if the account was deleted or suspended, the session ended, or the API key was deleted, rotated or expired meanwhile, the upload is removed and answers \`403\` \`notLoggedIn\`.\n\nBehind Cloudflare a request body can be at most 100 MB (Free and Pro plans), whatever the file size limit is, and a bigger one is refused before it reaches the API with an HTML \`413\`: use \`POST /upload/chunked\` for bigger files. ShareX and other plain uploaders are bound by that limit.`,
            security: writeSecurity,
            requestBody: {
                required: true,
                content: {
                    "multipart/form-data": {
                        schema: {
                            type: "object",
                            required: ["file"],
                            properties: {
                                file: {
                                    type: "string",
                                    contentMediaType: "application/octet-stream",
                                    description: `The file, up to the account's file size limit (the usage's \`maxFileSizeBytes\`, by default ${maxFileSizeBytes} bytes from \`UPLOAD_MAX_FILESIZE\` unless the superuser changed it). Only one, under this name. A part without a file name, or with one stripped to nothing by removing its path, counts as no file. The trimmed file name must be ${UPLOAD_FILE_NAME_MIN_LENGTH} character to ${UPLOAD_FILE_NAME_MAX_LENGTH} UTF-16 code units, without control characters.`
                                },
                                visibility: {
                                    type: "string",
                                    enum: [...uploadVisibilities],
                                    default: "private",
                                    description:
                                        "The only other field the upload reads. At most one field besides the file is allowed, up to 1 MB. Public uploads are discoverable, not unlisted: upload and user ids are MongoDB ObjectIds (mostly creation time plus a counter, shared by both), so anyone can find other public uploads and their file names, other users' included."
                                }
                            }
                        },
                        encoding: { file: { contentType: "application/octet-stream" } }
                    }
                }
            },
            responses: {
                "201": uploadAnswer("Stored: the new upload.", Responses.UserUploads.uploadSuccess),
                "400": errorResponse(
                    "No file, an invalid file name or visibility, or a malformed or over-limit multipart body (the multipart parser's own messages; `Unsupported content type:` repeats the sent `Content-Type`), or a body sent as invalid JSON.",
                    Responses.UserUploads.noFileProvided,
                    Responses.UserUploads.invalidFileName,
                    Responses.UserUploads.invalidVisibility,
                    ...multipartErrors,
                    ...multipartParserErrors,
                    Responses.invalidJson
                ),
                "403": apiKeyForbiddenResponse("uploads:write"),
                "409": errorResponse(
                    `The caller already has ${UPLOADS_PER_ACCOUNT} uploads, the most an account can have (checked before the quota and the file's type).`,
                    Responses.UserUploads.tooManyUploads
                ),
                "413": errorResponse(
                    "The request or its file is over the account's file size limit (the examples show \`UPLOAD_MAX_FILESIZE\`'s), the file would take the caller over their storage quota (checked before its type, so a file of any type gets it), or a JSON body is over its limit.",
                    uploadTooLargeError,
                    fileTooLargeError,
                    Responses.UserUploads.quotaExceeded,
                    Responses.requestTooLarge
                ),
                "415": errorResponse(
                    `The file's type isn't one of the allowed types (see the usage's \`allowedTypes\`), or it would be stored as \`.json\` but is over ${UPLOAD_JSON_VALIDATION_MAX_BYTES} bytes, which is refused without being read, or it only looks like MPEG audio (see above).`,
                    Responses.UserUploads.unsupportedFileType
                ),
                ...apiKeyResponses
            }
        }
    }
};
