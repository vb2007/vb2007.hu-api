import { EventEmitter } from "events";
import request from "supertest";
import supertest from "supertest";
import multer from "multer";
import crypto from "crypto";
import { execFile } from "child_process";
import { promisify } from "util";
import http from "http";
import express from "express";
import fs from "fs";
import os from "os";
import path from "path";
import { TestData } from "../constants/testData";
import { Responses } from "../constants/responses";
import * as multerHelpers from "../helpers/multer";
import { maxFileSizeBytes } from "../helpers/multer";
import * as settingsDatabase from "../database/settings";
import * as usersDatabase from "../database/users";
import { handleUpload } from "../middlewares";
import { defaultUploadQuotaBytes } from "../helpers/uploadQuota";
import { ALLOWED_UPLOAD_TYPES, UPLOAD_CATEGORIES } from "../constants/uploads";
import * as userUploadsDatabase from "../database/userUploads";
import { createUserUpload } from "../database/userUploads";
import { uploadFile } from "../controllers/userUploads";
import { firstOf, idIs, newObjectId } from "../helpers/prisma";
import { db } from "../prisma/db";
import {
    UPLOAD_FILE_NAME_MAX_LENGTH,
    UPLOAD_JSON_VALIDATION_MAX_BYTES,
    UPLOAD_MULTIPART_OVERHEAD_BYTES,
    UPLOAD_URL_TTL_SECONDS,
    UPLOADS_PER_ACCOUNT
} from "../constants/limits";
import { signUploadPath } from "../helpers/userUploads";
import { sessionCookie } from "../helpers/session";
import { createApiKeyToken, hashApiKey } from "../helpers/apiKeys";
import {
    TestUser,
    countOwnedContent,
    createTestUser,
    randomHex,
    sameUpload,
    sessionTokenOf,
    signedUrlPattern,
    unsignedUrl,
    updateStoredUser
} from "./helpers/testUsers";
import { OverLimitAnswer, sendOverLimitBody, sendRawRequests } from "./helpers/overLimitBody";

const testPng: Buffer = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64"
);

const overLimitBytes: number = 5 * maxFileSizeBytes;
const settleTimeoutMs: number = 5000;
const followUpWindowMs: number = 1000;

const formPart = (name: string, filename?: string): string =>
    `--xyz\r\nContent-Disposition: form-data; name="${name}"${filename ? `; filename="${filename}"` : ""}\r\n\r\n`;

const testJpeg: Buffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

const storedZip = (entries: Record<string, string>): Buffer =>
    Buffer.concat(
        Object.entries(entries).map(([name, content]) => {
            const header: Buffer = Buffer.alloc(30);
            header.writeUInt32LE(0x04034b50, 0);
            header.writeUInt16LE(20, 4);
            header.writeUInt32LE(content.length, 18);
            header.writeUInt32LE(content.length, 22);
            header.writeUInt16LE(name.length, 26);
            return Buffer.concat([header, Buffer.from(name), Buffer.from(content)]);
        })
    );

const openXmlZip = (part: string, contentType: string): Buffer =>
    storedZip({
        "[Content_Types].xml": `<Types><Override PartName="/${part}" ContentType="application/vnd.openxmlformats-officedocument.${contentType}.main+xml"/></Types>`,
        [part]: "<x/>"
    });

const ebml = (docType: string): Buffer =>
    Buffer.concat([
        Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x80 | (docType.length + 3), 0x42, 0x82]),
        Buffer.from([0x80 | docType.length]),
        Buffer.from(docType),
        Buffer.alloc(32)
    ]);

const padded = (...head: (string | number[])[]): Buffer =>
    Buffer.concat([
        ...head.map((part) =>
            typeof part === "string" ? Buffer.from(part, "latin1") : Buffer.from(part)
        ),
        Buffer.alloc(32)
    ]);

const jsonOfSize = (size: number): Buffer => {
    const content: Buffer = Buffer.alloc(size, " ");
    content.write("1", size - 1);
    return content;
};

const expectUploadResponse = (
    upload: any,
    userId: string,
    fileName: string,
    ext: string,
    visibility: string = "private"
): void => {
    const url: string = `${process.env.CDN_URL}/useruploads/${userId}/${upload.id}${ext}`;

    expect(upload).toEqual({
        id: expect.stringMatching(/^[0-9a-f]{24}$/),
        originalFileName: fileName,
        extension: ext,
        mimeType: "image/png",
        fileSize: testPng.length,
        visibility,
        url: visibility === "public" ? url : expect.stringMatching(signedUrlPattern(url)),
        uploadedOn: expect.any(String),
        updatedOn: expect.any(String)
    });

    if (visibility !== "public") {
        const expiresIn: number =
            Number(upload.url.match(signedUrlPattern(url))[1]) - Date.now() / 1000;

        expect(expiresIn).toBeGreaterThan(UPLOAD_URL_TTL_SECONDS - 60);
        expect(expiresIn).toBeLessThanOrEqual(UPLOAD_URL_TTL_SECONDS + 1);
    }
    expect(new Date(upload.uploadedOn).toISOString()).toBe(upload.uploadedOn);
    expect(new Date(upload.updatedOn).toISOString()).toBe(upload.updatedOn);
};

const uploadDiskPathOf = (userId: string, upload: any): string =>
    path.join(process.env.UPLOAD_DISK_DIRECTORY, userId, `${upload.id}${upload.extension}`);

const listUserUploadDir = (userId: string): string[] => {
    const userUploadDir: string = path.join(process.env.UPLOAD_DISK_DIRECTORY, userId);
    return fs.existsSync(userUploadDir) ? fs.readdirSync(userUploadDir).sort() : [];
};

describe("User Uploads API Tests", (): void => {
    let authCookie: string;
    let userId: string;
    let otherCookie: string;
    let otherUserId: string;
    let uploadId: string;
    let uploadDiskPath: string;

    beforeAll(async (): Promise<void> => {
        const owner: TestUser = await createTestUser();
        authCookie = owner.cookie;
        userId = owner.id;

        const other: TestUser = await createTestUser();
        otherCookie = other.cookie;
        otherUserId = other.id;

        const uploadResponse: supertest.Response = await request(TestData.apiURL)
            .post("/upload")
            .set("Cookie", authCookie)
            .attach("file", testPng, "test.png");

        expect(uploadResponse.status).toBe(201);

        uploadId = uploadResponse.body.upload.id;
        uploadDiskPath = uploadDiskPathOf(userId, uploadResponse.body.upload);
    });

    afterAll(async (): Promise<void> => {
        if (uploadId) {
            await request(TestData.apiURL).delete(`/upload/${uploadId}`).set("Cookie", authCookie);
        }
    });

    describe("GET /upload/:id", (): void => {
        it("should reject the request when not authenticated", async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .get(`/upload/${uploadId}`)
                .expect(403);

            expect(response.body).toHaveProperty("error", Responses.notLoggedIn);
        });

        it("should not return another user's upload", async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .get(`/upload/${uploadId}`)
                .set("Cookie", otherCookie)
                .expect(403);

            expect(response.body).toHaveProperty("error", Responses.notAuthorized);
        });

        it("should return 400 for a malformed ID", async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .get("/upload/abc")
                .set("Cookie", authCookie)
                .expect(400);

            expect(response.body).toHaveProperty("error", Responses.Database.invalidIdFormat);
        });

        it("should return 404 for a non-existing upload ID", async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .get(`/upload/${newObjectId()}`)
                .set("Cookie", authCookie)
                .expect(404);

            expect(response.body).toHaveProperty("error", Responses.UserUploads.uploadNotFound);
        });

        it("should return the owner's upload without disk details", async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .get(`/upload/${uploadId}`)
                .set("Cookie", authCookie)
                .expect("Content-Type", /json/)
                .expect(200);

            expectUploadResponse(response.body.upload, userId, "test.png", ".png");
            expect(response.body.upload.id).toBe(uploadId);
        });
    });

    describe("DELETE /upload/:id", (): void => {
        it("should not delete another user's upload", async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .delete(`/upload/${uploadId}`)
                .set("Cookie", otherCookie)
                .expect(403);

            expect(response.body).toHaveProperty("error", Responses.notAuthorized);
            expect(fs.existsSync(uploadDiskPath)).toBe(true);
        });

        it("should return 400 for a malformed ID", async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .delete("/upload/abc")
                .set("Cookie", authCookie)
                .expect(400);

            expect(response.body).toHaveProperty("error", Responses.Database.invalidIdFormat);
        });

        it("should return 404 for a non-existing upload ID", async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .delete(`/upload/${newObjectId()}`)
                .set("Cookie", authCookie)
                .expect(404);

            expect(response.body).toHaveProperty("error", Responses.UserUploads.uploadNotFound);
        });

        it("should delete the owner's upload and its file", async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .delete(`/upload/${uploadId}`)
                .set("Cookie", authCookie)
                .expect(200);

            expect(response.body).toEqual({
                message: Responses.UserUploads.uploadDeletedSuccess,
                upload: { id: uploadId }
            });
            expect(fs.existsSync(uploadDiskPath)).toBe(false);

            await request(TestData.apiURL)
                .get(`/upload/${uploadId}`)
                .set("Cookie", authCookie)
                .expect(404);

            uploadId = undefined;
        });
    });

    describe("PATCH /upload/:id", (): void => {
        let patchUpload: any;

        const patchRequest = (body: object, cookie: string = authCookie): supertest.Test =>
            request(TestData.apiURL)
                .patch(`/upload/${patchUpload.id}`)
                .set("Cookie", cookie)
                .send(body);

        beforeAll(async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .post("/upload")
                .set("Cookie", authCookie)
                .attach("file", testPng, "patch.png")
                .expect(201);

            patchUpload = response.body.upload;
        });

        afterAll(async (): Promise<void> => {
            if (patchUpload) {
                await request(TestData.apiURL)
                    .delete(`/upload/${patchUpload.id}`)
                    .set("Cookie", authCookie);
            }
        });

        it("should rename the upload without changing its file or url", async (): Promise<void> => {
            const response: supertest.Response = await patchRequest({
                originalFileName: "  renamed.jpg  "
            })
                .expect("Content-Type", /json/)
                .expect(200);

            expect(response.body.message).toBe(Responses.UserUploads.uploadUpdatedSuccess);

            const { upload } = response.body;
            expectUploadResponse(upload, userId, "renamed.jpg", ".png", "private");
            expect(upload.id).toBe(patchUpload.id);
            expect(upload.url).toEqual(sameUpload(patchUpload).url);
            expect(upload.uploadedOn).toBe(patchUpload.uploadedOn);
            expect(new Date(upload.updatedOn).getTime()).toBeGreaterThan(
                new Date(patchUpload.updatedOn).getTime()
            );
            expect(fs.readFileSync(uploadDiskPathOf(userId, upload))).toEqual(testPng);
        });

        it("should change the visibility", async (): Promise<void> => {
            const response: supertest.Response = await patchRequest({
                visibility: "public"
            }).expect(200);

            expectUploadResponse(response.body.upload, userId, "renamed.jpg", ".png", "public");

            const detailsResponse: supertest.Response = await request(TestData.apiURL)
                .get(`/upload/${patchUpload.id}`)
                .set("Cookie", authCookie)
                .expect(200);

            expect(detailsResponse.body.upload.visibility).toBe("public");
        });

        it("should rename and change the visibility at once", async (): Promise<void> => {
            const response: supertest.Response = await patchRequest({
                originalFileName: "both.png",
                visibility: "private"
            }).expect(200);

            expectUploadResponse(response.body.upload, userId, "both.png", ".png", "private");
        });

        it("should return 400 when there is nothing to update", async (): Promise<void> => {
            const response: supertest.Response = await patchRequest({})
                .expect("Content-Type", /json/)
                .expect(400);

            expect(response.body).toEqual({ error: Responses.UserUploads.nothingToUpdate });
        });

        it.each([
            ["an empty name", "   "],
            ["a name over 255 characters", "a".repeat(256)],
            ["a slash", "dir/name.png"],
            ["a backslash", "dir\\name.png"],
            ["a control character", "name\u0000.png"],
            ["a DEL character", "name\u007f.png"],
            ["a non-string name", 42]
        ])(
            "should return 400 for %s",
            async (_: string, originalFileName: unknown): Promise<void> => {
                const response: supertest.Response = await patchRequest({
                    originalFileName
                }).expect(400);

                expect(response.body).toEqual({ error: Responses.UserUploads.invalidFileName });
            }
        );

        it("should return 400 for an invalid visibility", async (): Promise<void> => {
            const response: supertest.Response = await patchRequest({
                visibility: "secret"
            }).expect(400);

            expect(response.body).toEqual({ error: Responses.UserUploads.invalidVisibility });
        });

        it("should not update another user's upload", async (): Promise<void> => {
            const response: supertest.Response = await patchRequest(
                { originalFileName: "stolen.png" },
                otherCookie
            ).expect(403);

            expect(response.body).toHaveProperty("error", Responses.notAuthorized);

            const detailsResponse: supertest.Response = await request(TestData.apiURL)
                .get(`/upload/${patchUpload.id}`)
                .set("Cookie", authCookie)
                .expect(200);

            expect(detailsResponse.body.upload.originalFileName).toBe("both.png");
        });

        it("should return 404 for a non-existing upload ID", async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .patch(`/upload/${newObjectId()}`)
                .set("Cookie", authCookie)
                .send({ visibility: "public" })
                .expect(404);

            expect(response.body).toHaveProperty("error", Responses.UserUploads.uploadNotFound);
        });
    });

    describe("superuser on another user's upload", (): void => {
        const superuserCookie: string = TestData.superuser.cookie;
        let ownedUpload: any;

        const getUsageOf = async (cookie: string): Promise<any> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .get("/uploads/usage")
                .set("Cookie", cookie)
                .expect(200);

            return response.body;
        };

        beforeAll(async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .post("/upload")
                .set("Cookie", otherCookie)
                .attach("file", testPng, "owned.png")
                .expect(201);

            ownedUpload = response.body.upload;
        });

        afterAll(async (): Promise<void> => {
            if (ownedUpload) {
                await request(TestData.apiURL)
                    .delete(`/upload/${ownedUpload.id}`)
                    .set("Cookie", otherCookie);
            }
        });

        it("should return another user's upload", async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .get(`/upload/${ownedUpload.id}`)
                .set("Cookie", superuserCookie)
                .expect(200);

            expect(response.body.upload).toEqual(sameUpload(ownedUpload));
        });

        it("should rename and change the visibility of another user's upload", async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .patch(`/upload/${ownedUpload.id}`)
                .set("Cookie", superuserCookie)
                .send({ originalFileName: "moderated.png", visibility: "public" })
                .expect(200);

            expectUploadResponse(
                response.body.upload,
                otherUserId,
                "moderated.png",
                ".png",
                "public"
            );

            const detailsResponse: supertest.Response = await request(TestData.apiURL)
                .get(`/upload/${ownedUpload.id}`)
                .set("Cookie", otherCookie)
                .expect(200);

            expect(detailsResponse.body.upload).toMatchObject({
                originalFileName: "moderated.png",
                visibility: "public",
                url: unsignedUrl(ownedUpload.url)
            });
            expect(fs.readFileSync(uploadDiskPathOf(otherUserId, ownedUpload))).toEqual(testPng);
        });

        it("should delete another user's upload from the owner's usage", async (): Promise<void> => {
            const ownerUsageBefore: any = await getUsageOf(otherCookie);
            const superuserUsageBefore: any = await getUsageOf(superuserCookie);

            const response: supertest.Response = await request(TestData.apiURL)
                .delete(`/upload/${ownedUpload.id}`)
                .set("Cookie", superuserCookie)
                .expect(200);

            expect(response.body).toEqual({
                message: Responses.UserUploads.uploadDeletedSuccess,
                upload: { id: ownedUpload.id }
            });
            expect(fs.existsSync(uploadDiskPathOf(otherUserId, ownedUpload))).toBe(false);

            await request(TestData.apiURL)
                .get(`/upload/${ownedUpload.id}`)
                .set("Cookie", otherCookie)
                .expect(404);

            const ownerUsageAfter: any = await getUsageOf(otherCookie);
            expect(ownerUsageAfter.usedBytes).toBe(ownerUsageBefore.usedBytes - testPng.length);
            expect(ownerUsageAfter.count).toBe(ownerUsageBefore.count - 1);
            expect((await getUsageOf(superuserCookie)).usedBytes).toBe(
                superuserUsageBefore.usedBytes
            );

            ownedUpload = undefined;
        });
    });

    describe("POST /upload", (): void => {
        it("should store the file at <userId>/<id><ext>", async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .post("/upload")
                .set("Cookie", authCookie)
                .attach("file", testPng, "Upper Case.PNG")
                .expect("Content-Type", /json/)
                .expect(201);

            expect(Object.keys(response.body).sort()).toEqual(["message", "upload"]);
            expect(response.body.message).toBe(Responses.UserUploads.uploadSuccess);

            const { upload } = response.body;
            expectUploadResponse(upload, userId, "Upper Case.PNG", ".png");
            expect(
                unsignedUrl(upload.url).endsWith(`/useruploads/${userId}/${upload.id}.png`)
            ).toBe(true);

            const diskPath: string = uploadDiskPathOf(userId, upload);
            expect(fs.readFileSync(diskPath)).toEqual(testPng);

            await request(TestData.apiURL)
                .delete(`/upload/${upload.id}`)
                .set("Cookie", authCookie)
                .expect(200);

            expect(fs.existsSync(diskPath)).toBe(false);
        });

        it("should default to private without a visibility field", async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .post("/upload")
                .set("Cookie", authCookie)
                .attach("file", testPng, "default.png")
                .expect(201);

            expectUploadResponse(response.body.upload, userId, "default.png", ".png", "private");

            await request(TestData.apiURL)
                .delete(`/upload/${response.body.upload.id}`)
                .set("Cookie", authCookie)
                .expect(200);
        });

        it("should store a public upload when visibility is public", async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .post("/upload")
                .set("Cookie", authCookie)
                .field("visibility", "public")
                .attach("file", testPng, "public.png")
                .expect(201);

            const { upload } = response.body;
            expectUploadResponse(upload, userId, "public.png", ".png", "public");

            const detailsResponse: supertest.Response = await request(TestData.apiURL)
                .get(`/upload/${upload.id}`)
                .set("Cookie", authCookie)
                .expect(200);

            expect(detailsResponse.body.upload.visibility).toBe("public");

            await request(TestData.apiURL)
                .delete(`/upload/${upload.id}`)
                .set("Cookie", authCookie)
                .expect(200);
        });

        it("should return 400 and remove the file for an invalid visibility", async (): Promise<void> => {
            const filesBefore: string[] = listUserUploadDir(userId);

            const response: supertest.Response = await request(TestData.apiURL)
                .post("/upload")
                .set("Cookie", authCookie)
                .field("visibility", "secret")
                .attach("file", testPng, "secret.png")
                .expect("Content-Type", /json/)
                .expect(400);

            expect(response.body).toEqual({ error: Responses.UserUploads.invalidVisibility });
            expect(listUserUploadDir(userId)).toEqual(filesBefore);
        });

        const postFileNamed = (fileName: string): supertest.Test =>
            request(TestData.apiURL)
                .post("/upload")
                .set("Cookie", authCookie)
                .set("Content-Type", "multipart/form-data; boundary=xyz")
                .send(
                    Buffer.concat([
                        Buffer.from(formPart("file", fileName)),
                        testPng,
                        Buffer.from("\r\n--xyz--\r\n")
                    ])
                );

        it.each([
            ["a whitespace-only name", "   "],
            ["a name over 255 characters", `${"a".repeat(252)}.png`],
            ["a name of 300 characters", `${"a".repeat(296)}.png`],
            ["an escaped line feed", "name%0A.png"],
            ["a tab", "name\t.png"]
        ])(
            "should return 400 and keep no file or record for %s",
            async (_: string, fileName: string): Promise<void> => {
                const filesBefore: string[] = listUserUploadDir(userId);
                const uploadsBefore: number = (await countOwnedContent(userId)).uploads;

                const response: supertest.Response = await postFileNamed(fileName)
                    .expect("Content-Type", /json/)
                    .expect(400);

                expect(response.body).toEqual({ error: Responses.UserUploads.invalidFileName });
                expect(listUserUploadDir(userId)).toEqual(filesBefore);
                expect((await countOwnedContent(userId)).uploads).toBe(uploadsBefore);
            }
        );

        it.each([
            ["a dot", "."],
            ["two dots", ".."],
            ["a folder path", "dir/"]
        ])(
            "should return 400 noFileProvided for a name stripped to nothing: %s",
            async (_: string, fileName: string): Promise<void> => {
                const filesBefore: string[] = listUserUploadDir(userId);

                const response: supertest.Response = await postFileNamed(fileName).expect(400);

                expect(response.body).toEqual({ error: Responses.UserUploads.noFileProvided });
                expect(listUserUploadDir(userId)).toEqual(filesBefore);
            }
        );

        it.each([
            ["a name of 255 characters", `${"a".repeat(251)}.png`, `${"a".repeat(251)}.png`],
            ["a padded name, trimmed", "  padded.png  ", "padded.png"],
            ["a name with a path, without it", "dir/name.png", "name.png"]
        ])(
            "should store %s",
            async (_: string, fileName: string, storedName: string): Promise<void> => {
                const response: supertest.Response = await postFileNamed(fileName).expect(201);

                expectUploadResponse(response.body.upload, userId, storedName, ".png");

                await request(TestData.apiURL)
                    .delete(`/upload/${response.body.upload.id}`)
                    .set("Cookie", authCookie)
                    .expect(200);
            }
        );

        it("should return 413 when the file is larger than the limit", async (): Promise<void> => {
            const filesBefore: string[] = listUserUploadDir(userId);

            const response: supertest.Response = await request(TestData.apiURL)
                .post("/upload")
                .set("Cookie", authCookie)
                .attach("file", Buffer.alloc(maxFileSizeBytes + 1), "too-large.png")
                .expect("Content-Type", /json/)
                .expect(413);

            expect(response.body).toHaveProperty(
                "error",
                Responses.UserUploads.fileTooLarge(maxFileSizeBytes)
            );
            expect(listUserUploadDir(userId)).toEqual(filesBefore);
        });

        it.each([
            [
                "a Content-Length over the limit",
                { "Content-Length": String(overLimitBytes) },
                Responses.UserUploads.uploadTooLarge(maxFileSizeBytes)
            ],
            [
                "a streamed file passing the limit",
                {},
                Responses.UserUploads.fileTooLarge(maxFileSizeBytes)
            ]
        ])(
            "should answer 413 and close the connection before reading all of %s",
            async (
                description: string,
                headers: Record<string, string>,
                error: string
            ): Promise<void> => {
                const filesBefore: string[] = listUserUploadDir(userId);

                const answer: OverLimitAnswer = await sendOverLimitBody(
                    "/upload",
                    {
                        Cookie: authCookie,
                        "Content-Type": "multipart/form-data; boundary=xyz",
                        ...headers
                    },
                    '--xyz\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\n\r\n',
                    overLimitBytes
                );

                expect(answer.statuses).toEqual([413]);
                expect(answer.headers).toMatch(/^Connection: close$/im);
                expect(answer.body).toEqual({ error });
                expect(answer.sentBytes).toBeLessThan(overLimitBytes);
                expect(listUserUploadDir(userId)).toEqual(filesBefore);
            }
        );

        it("should answer 403 to an unauthenticated upload with a Content-Length over the limit", async (): Promise<void> => {
            const response: http.IncomingMessage = await new Promise((resolve, reject): void => {
                const uploadRequest: http.ClientRequest = http.request(
                    `${TestData.apiURL}/upload`,
                    {
                        method: "POST",
                        agent: false,
                        headers: {
                            "Content-Type": "multipart/form-data; boundary=xyz",
                            "Content-Length": overLimitBytes
                        }
                    }
                );
                uploadRequest.on("response", (response: http.IncomingMessage): void => {
                    resolve(response);
                    uploadRequest.destroy();
                });
                uploadRequest.on("error", reject);
                uploadRequest.flushHeaders();
            });

            expect(response.statusCode).toBe(403);
        });

        it("should answer 403 and close the connection before reading all of an unauthenticated upload", async (): Promise<void> => {
            const answer: OverLimitAnswer = await sendOverLimitBody(
                "/upload",
                { "Content-Type": "multipart/form-data; boundary=xyz" },
                formPart("file", "a.txt"),
                overLimitBytes
            );

            expect(answer.statuses).toEqual([403]);
            expect(answer.headers).toMatch(/^Connection: close$/im);
            expect(answer.body).toEqual({ error: Responses.notLoggedIn });
            expect(answer.sentBytes).toBeLessThan(overLimitBytes);
        });

        it.each([
            [
                "a second field",
                `${formPart("visibility")}public\r\n${formPart("note")}`,
                "LIMIT_FIELD_COUNT"
            ],
            [
                "a file under another field name",
                formPart("other", "a.txt"),
                "LIMIT_UNEXPECTED_FILE"
            ],
            [
                "a second file",
                `${formPart("file", "a.txt")}a\r\n${formPart("file", "b.txt")}`,
                "LIMIT_FILE_COUNT"
            ],
            [
                "a field value over 1 MB",
                `${formPart("visibility")}${"a".repeat(1024 * 1024 + 1)}\r\n--xyz\r\n`,
                "LIMIT_FIELD_VALUE"
            ],
            [
                "a part without a name",
                "--xyz\r\nContent-Disposition: form-data\r\n\r\npublic\r\n--xyz\r\n",
                "MISSING_FIELD_NAME"
            ]
        ])(
            "should answer 400 and close the connection at %s",
            async (description: string, firstBytes: string, code: string): Promise<void> => {
                const filesBefore: string[] = listUserUploadDir(userId);

                const answer: OverLimitAnswer = await sendOverLimitBody(
                    "/upload",
                    { Cookie: authCookie, "Content-Type": "multipart/form-data; boundary=xyz" },
                    firstBytes,
                    overLimitBytes
                );

                expect(answer.statuses).toEqual([400]);
                expect(answer.headers).toMatch(/^Connection: close$/im);
                expect(answer.body).toEqual({
                    error: new multer.MulterError(code as multer.ErrorCode).message
                });
                expect(answer.sentBytes).toBeLessThan(overLimitBytes);
                expect(listUserUploadDir(userId)).toEqual(filesBefore);
            }
        );

        it("should answer 400 and close the connection at a malformed part header", async (): Promise<void> => {
            const answer: OverLimitAnswer = await sendOverLimitBody(
                "/upload",
                { Cookie: authCookie, "Content-Type": "multipart/form-data; boundary=xyz" },
                "--xyz\r\nBad Header: x\r\n\r\n",
                overLimitBytes
            );

            expect(answer.statuses).toEqual([400]);
            expect(answer.headers).toMatch(/^Connection: close$/im);
            expect(answer.body).toEqual({ error: "Malformed part header" });
            expect(answer.sentBytes).toBeLessThan(overLimitBytes);
        });

        describe("with a request pipelined after a rejected upload", (): void => {
            let pipelineUser: TestUser;

            beforeAll(async (): Promise<void> => {
                pipelineUser = await createTestUser("uppipe");
            });

            const shortUrlsTotal = async (): Promise<number> =>
                (
                    await request(TestData.apiURL)
                        .get("/shortenUrls")
                        .set("Cookie", pipelineUser.cookie)
                        .expect(200)
                ).body.pagination.total;

            const sendWithFollowUp = (uploadBody: Buffer): Promise<number[]> => {
                const host: string = `Host: ${process.env.APP_IP}`;
                const shortUrlBody: string = JSON.stringify({
                    url: `https://${TestData.runId}-${randomHex(8)}.vb2007.test/`
                });

                return sendRawRequests(
                    Buffer.concat([
                        Buffer.from(
                            `POST /upload HTTP/1.1\r\n${host}\r\nCookie: ${pipelineUser.cookie}\r\nContent-Type: multipart/form-data; boundary=xyz\r\nContent-Length: ${uploadBody.length}\r\n\r\n`
                        ),
                        uploadBody,
                        Buffer.from(
                            `POST /shortenUrl HTTP/1.1\r\n${host}\r\nCookie: ${pipelineUser.cookie}\r\nContent-Type: application/json\r\nContent-Length: ${shortUrlBody.length}\r\nConnection: close\r\n\r\n${shortUrlBody}`
                        )
                    ])
                );
            };

            it("should not run the request pipelined after a file passing the limit", async (): Promise<void> => {
                const totalBefore: number = await shortUrlsTotal();

                const statuses: number[] = await sendWithFollowUp(
                    Buffer.concat([
                        Buffer.from(formPart("file", "big.txt")),
                        Buffer.alloc(maxFileSizeBytes + 1, "a"),
                        Buffer.from("\r\n--xyz--\r\n")
                    ])
                );

                expect(statuses).toEqual([413]);

                await new Promise((resolve) => setTimeout(resolve, followUpWindowMs));

                expect(await shortUrlsTotal()).toBe(totalBefore);
            });

            it.each([
                ["a second field", `${formPart("visibility")}public\r\n${formPart("note")}x\r\n`],
                [
                    "a second file",
                    `${formPart("file", "a.txt")}a\r\n${formPart("file", "b.txt")}b\r\n`
                ]
            ])(
                "should answer the request pipelined after %s in a body read in full",
                async (description: string, parts: string): Promise<void> => {
                    const totalBefore: number = await shortUrlsTotal();

                    const statuses: number[] = await sendWithFollowUp(
                        Buffer.from(`${parts}--xyz--\r\n`)
                    );

                    expect(statuses).toEqual([400, 201]);
                    expect(await shortUrlsTotal()).toBe(totalBefore + 1);
                }
            );
        });

        it("should answer 413 and close the connection once a streamed field passes the request size limit", async (): Promise<void> => {
            const answer: OverLimitAnswer = await sendOverLimitBody(
                "/upload",
                { Cookie: authCookie, "Content-Type": "multipart/form-data; boundary=xyz" },
                formPart("visibility"),
                overLimitBytes
            );

            expect(answer.statuses).toEqual([413]);
            expect(answer.headers).toMatch(/^Connection: close$/im);
            expect(answer.body).toEqual({
                error: Responses.UserUploads.uploadTooLarge(maxFileSizeBytes)
            });
            expect(answer.sentBytes).toBeLessThan(overLimitBytes);
        });

        it("should keep no upload answered 413 while its streamed body still completes", async (): Promise<void> => {
            const filesBefore: string[] = listUserUploadDir(userId);
            const uploadsTotal = async (): Promise<number> =>
                (
                    await request(TestData.apiURL)
                        .get("/uploads")
                        .set("Cookie", authCookie)
                        .expect(200)
                ).body.pagination.total;
            const totalBefore: number = await uploadsTotal();
            const body: Buffer = Buffer.concat([
                Buffer.alloc(2 * UPLOAD_MULTIPART_OVERHEAD_BYTES, "a"),
                Buffer.from(`\r\n${formPart("file", "fits.png")}`),
                testPng,
                Buffer.alloc(maxFileSizeBytes - testPng.length),
                Buffer.from("\r\n--xyz--\r\n")
            ]);

            const statuses: number[] = await sendRawRequests(
                Buffer.concat([
                    Buffer.from(
                        `POST /upload HTTP/1.1\r\nHost: ${process.env.APP_IP}\r\nCookie: ${authCookie}\r\nContent-Type: multipart/form-data; boundary=xyz\r\nTransfer-Encoding: chunked\r\n\r\n${body.length.toString(16)}\r\n`
                    ),
                    body,
                    Buffer.from("\r\n0\r\n\r\n")
                ])
            );

            expect(statuses).toEqual([413]);

            const isUnchanged = async (): Promise<boolean> =>
                listUserUploadDir(userId).join() === filesBefore.join() &&
                (await uploadsTotal()) === totalBefore;
            const deadline: number = Date.now() + settleTimeoutMs;

            while (!(await isUnchanged()) && Date.now() < deadline) {
                await new Promise((resolve) => setTimeout(resolve, 50));
            }

            expect(listUserUploadDir(userId)).toEqual(filesBefore);
            expect(await uploadsTotal()).toBe(totalBefore);
        });

        it.each([
            [
                "a Content-Length over the limit",
                true,
                String(overLimitBytes),
                413,
                Responses.UserUploads.uploadTooLarge(maxFileSizeBytes)
            ],
            ["no session", false, String(maxFileSizeBytes), 403, Responses.notLoggedIn]
        ])(
            "should answer an Expect: 100-continue upload with %s without 100 Continue",
            async (
                description: string,
                isLoggedIn: boolean,
                contentLength: string,
                status: number,
                error: string
            ): Promise<void> => {
                const answer: OverLimitAnswer = await sendOverLimitBody(
                    "/upload",
                    {
                        ...(isLoggedIn ? { Cookie: authCookie } : {}),
                        "Content-Type": "multipart/form-data; boundary=xyz",
                        "Content-Length": contentLength,
                        Expect: "100-continue"
                    },
                    formPart("file", "a.txt"),
                    Number(contentLength)
                );

                expect(answer.statuses).toEqual([status]);
                expect(answer.headers).toMatch(/^Connection: close$/im);
                expect(answer.body).toEqual({ error });
                expect(answer.sentBytes).toBe(0);
            }
        );

        it("should accept an upload that waits for 100 Continue", async (): Promise<void> => {
            const body: Buffer = Buffer.concat([
                Buffer.from(formPart("file", "continue.png")),
                testPng,
                Buffer.from("\r\n--xyz--\r\n")
            ]);

            const response: { statusCode: number; body: any } = await new Promise(
                (resolve, reject): void => {
                    const uploadRequest: http.ClientRequest = http.request(
                        `${TestData.apiURL}/upload`,
                        {
                            method: "POST",
                            agent: false,
                            headers: {
                                Cookie: authCookie,
                                "Content-Type": "multipart/form-data; boundary=xyz",
                                "Content-Length": body.length,
                                Expect: "100-continue"
                            }
                        },
                        (res: http.IncomingMessage): void => {
                            let text: string = "";
                            res.on("data", (chunk: Buffer): void => {
                                text += chunk.toString();
                            });
                            res.on("end", (): void =>
                                resolve({ statusCode: res.statusCode, body: JSON.parse(text) })
                            );
                        }
                    );
                    uploadRequest.on("continue", (): void => {
                        uploadRequest.end(body);
                    });
                    uploadRequest.on("error", reject);
                    uploadRequest.flushHeaders();
                }
            );

            expect(response.statusCode).toBe(201);

            await request(TestData.apiURL)
                .delete(`/upload/${response.body.upload.id}`)
                .set("Cookie", authCookie)
                .expect(200);
        });

        it("should answer 413 for the request size when a fitting file comes with too much else", async (): Promise<void> => {
            const filesBefore: string[] = listUserUploadDir(userId);
            const body: Buffer = Buffer.concat([
                Buffer.from(
                    `--xyz\r\nContent-Disposition: form-data; name="note"\r\n\r\n${"a".repeat(UPLOAD_MULTIPART_OVERHEAD_BYTES)}\r\n`
                ),
                Buffer.from(
                    '--xyz\r\nContent-Disposition: form-data; name="file"; filename="fits.txt"\r\n\r\n'
                ),
                Buffer.alloc(maxFileSizeBytes, "a"),
                Buffer.from("\r\n--xyz--\r\n")
            ]);

            const response: supertest.Response = await request(TestData.apiURL)
                .post("/upload")
                .set("Cookie", authCookie)
                .set("Content-Type", "multipart/form-data; boundary=xyz")
                .send(body)
                .expect("Connection", "close")
                .expect(413);

            expect(response.body).toEqual({
                error: Responses.UserUploads.uploadTooLarge(maxFileSizeBytes)
            });
            expect(listUserUploadDir(userId)).toEqual(filesBefore);
        });

        it("should accept a file of exactly the size limit", async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .post("/upload")
                .set("Cookie", authCookie)
                .field("visibility", "public")
                .attach("file", Buffer.alloc(maxFileSizeBytes, "a"), "exact.txt")
                .expect(201);

            expect(response.body.upload.fileSize).toBe(maxFileSizeBytes);

            await request(TestData.apiURL)
                .delete(`/upload/${response.body.upload.id}`)
                .set("Cookie", authCookie)
                .expect(200);
        });

        it("should return 400 when no file is provided", async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .post("/upload")
                .set("Cookie", authCookie)
                .field("description", "no file attached")
                .expect("Content-Type", /json/)
                .expect(400);

            expect(response.body).toHaveProperty("error", Responses.UserUploads.noFileProvided);
        });

        it.each([
            ["multipart/form-data; boundary=xyz", "Unexpected end of form"],
            ["multipart/form-data", "Multipart: Boundary not found"]
        ])(
            "should return a JSON 400 for a malformed body with the content type %s",
            async (contentType: string, message: string): Promise<void> => {
                const response: supertest.Response = await request(TestData.apiURL)
                    .post("/upload")
                    .set("Cookie", authCookie)
                    .set("Content-Type", contentType)
                    .send("garbage")
                    .expect("Content-Type", /json/)
                    .expect(400);

                expect(response.body).toEqual({ error: message });
            }
        );

        it("should return a JSON 400 and keep no file for a truncated file part", async (): Promise<void> => {
            const filesBefore: string[] = listUserUploadDir(userId);
            const truncatedBody: Buffer = Buffer.concat([
                Buffer.from(
                    '--xyz\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\n\r\n'
                ),
                testPng
            ]);

            const response: supertest.Response = await request(TestData.apiURL)
                .post("/upload")
                .set("Cookie", authCookie)
                .set("Content-Type", "multipart/form-data; boundary=xyz")
                .send(truncatedBody)
                .expect("Content-Type", /json/)
                .expect(400);

            expect(response.body).toEqual({ error: "Unexpected end of form" });
            expect(listUserUploadDir(userId)).toEqual(filesBefore);
        });
    });

    describe("POST /upload file types", (): void => {
        const expectStored = async (
            content: Buffer,
            fileName: string,
            mimeType: string,
            extension: string
        ): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .post("/upload")
                .set("Cookie", authCookie)
                .attach("file", content, fileName)
                .expect(201);

            const { upload } = response.body;
            expect(upload.mimeType).toBe(mimeType);
            expect(upload.extension).toBe(extension);
            expect(
                unsignedUrl(upload.url).endsWith(`/useruploads/${userId}/${upload.id}${extension}`)
            ).toBe(true);
            expect(fs.readFileSync(uploadDiskPathOf(userId, upload))).toEqual(content);
            expect(listUserUploadDir(userId).filter((file) => file.startsWith(upload.id))).toEqual([
                `${upload.id}${extension}`
            ]);

            await request(TestData.apiURL)
                .delete(`/upload/${upload.id}`)
                .set("Cookie", authCookie)
                .expect(200);

            expect(listUserUploadDir(userId).some((file) => file.startsWith(upload.id))).toBe(
                false
            );
        };

        const expectUnsupported = async (
            content: Buffer,
            fileName: string,
            contentType: string
        ): Promise<void> => {
            const filesBefore: string[] = listUserUploadDir(userId);

            const response: supertest.Response = await request(TestData.apiURL)
                .post("/upload")
                .set("Cookie", authCookie)
                .attach("file", content, { filename: fileName, contentType })
                .expect("Content-Type", /json/)
                .expect(415);

            expect(response.body).toEqual({ error: Responses.UserUploads.unsupportedFileType });
            expect(listUserUploadDir(userId)).toEqual(filesBefore);
        };

        it("should store a PNG named .txt as .png", async (): Promise<void> => {
            await expectStored(testPng, "image.txt", "image/png", ".png");
        });

        it("should store a .jpeg upload as .jpg", async (): Promise<void> => {
            await expectStored(testJpeg, "photo.jpeg", "image/jpeg", ".jpg");
        });

        it("should store a PNG without an extension as .png", async (): Promise<void> => {
            await expectStored(testPng, "image", "image/png", ".png");
        });

        it("should store an MPEG Layer III file as .mp3", async (): Promise<void> => {
            const frame: Buffer = Buffer.concat([
                Buffer.from([0xff, 0xfb, 0x90, 0x00]),
                Buffer.alloc(413)
            ]);
            await expectStored(Buffer.concat([frame, frame]), "song.mp3", "audio/mpeg", ".mp3");
        });

        it.each([
            ["a Matroska video", ebml("matroska"), "movie.mkv", "video/matroska", ".mkv"],
            ["a WebM video", ebml("webm"), "movie.webm", "video/webm", ".webm"],
            [
                "a Matroska video named .mp4",
                ebml("matroska"),
                "movie.mp4",
                "video/matroska",
                ".mkv"
            ],
            [
                "an AVI video",
                padded("RIFF", [0, 16, 0, 0], "AVI LIST"),
                "clip.avi",
                "video/vnd.avi",
                ".avi"
            ],
            [
                "an M4V video",
                padded([0, 0, 0, 24], "ftypM4V ", [0, 0, 0, 0], "M4V isom"),
                "clip.m4v",
                "video/x-m4v",
                ".m4v"
            ],
            [
                "a 3GP video",
                padded([0, 0, 0, 24], "ftyp3gp4", [0, 0, 0, 0], "isom3gp4"),
                "clip.3gp",
                "video/3gpp",
                ".3gp"
            ],
            [
                "an AAC audio file",
                padded([0xff, 0xf1, 0x50, 0x80, 0x01, 0x1f, 0xfc]),
                "song.aac",
                "audio/aac",
                ".aac"
            ],
            ["a BMP image", padded("BM"), "image.bmp", "image/bmp", ".bmp"],
            ["a TIFF image", padded("II*", [0]), "image.tif", "image/tiff", ".tiff"],
            ["an ICO image", padded([0, 0, 1, 0]), "icon.ico", "image/x-icon", ".ico"],
            [
                "a HEIC image",
                padded([0, 0, 0, 24], "ftypheic", [0, 0, 0, 0], "heicmif1"),
                "photo.heic",
                "image/heic",
                ".heic"
            ],
            [
                "a HEIF image",
                padded([0, 0, 0, 24], "ftypmif1", [0, 0, 0, 0], "mif1heic"),
                "photo.heif",
                "image/heic",
                ".heic"
            ],
            [
                "a DOCX document",
                openXmlZip("word/document.xml", "wordprocessingml.document"),
                "doc.docx",
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                ".docx"
            ],
            [
                "an XLSX document",
                openXmlZip("xl/workbook.xml", "spreadsheetml.sheet"),
                "sheet.xlsx",
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                ".xlsx"
            ],
            [
                "a PPTX document",
                openXmlZip("ppt/presentation.xml", "presentationml.presentation"),
                "deck.pptx",
                "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                ".pptx"
            ],
            [
                "an ODT document",
                storedZip({ mimetype: "application/vnd.oasis.opendocument.text" }),
                "doc.odt",
                "application/vnd.oasis.opendocument.text",
                ".odt"
            ],
            [
                "an EPUB book",
                storedZip({ mimetype: "application/epub+zip" }),
                "book.epub",
                "application/epub+zip",
                ".epub"
            ],
            [
                "a RAR archive",
                padded("Rar!", [0x1a, 0x07, 0x00]),
                "files.rar",
                "application/x-rar-compressed",
                ".rar"
            ],
            ["a BZip2 archive", padded("BZh91AY&SY"), "files.bz2", "application/x-bzip2", ".bz2"],
            ["an XZ archive", padded([0xfd], "7zXZ", [0]), "files.xz", "application/x-xz", ".xz"],
            [
                "a Zstandard archive",
                padded([0x28, 0xb5, 0x2f, 0xfd]),
                "files.zst",
                "application/zstd",
                ".zst"
            ]
        ])(
            "should store %s",
            async (
                _name: string,
                content: Buffer,
                fileName: string,
                mimeType: string,
                extension: string
            ): Promise<void> => {
                await expectStored(content, fileName, mimeType, extension);
            }
        );

        it("should store a plain zip named .docx as .zip", async (): Promise<void> => {
            await expectStored(
                storedZip({ "notes.txt": "hello" }),
                "doc.docx",
                "application/zip",
                ".zip"
            );
        });

        it("should accept a UTF-8 .md file as text/markdown", async (): Promise<void> => {
            const markdown: Buffer = Buffer.from("# Title\n\nÁrvíztűrő tükörfúrógép\n");
            await expectStored(markdown, "notes.md", "text/markdown", ".md");
        });

        it("should detect a .txt file by its trimmed name", async (): Promise<void> => {
            await expectStored(Buffer.from("plain text\n"), "notes.txt   ", "text/plain", ".txt");
        });

        it("should accept a valid .json file", async (): Promise<void> => {
            const json: Buffer = Buffer.from('{"key": "value"}');
            await expectStored(json, "data.json", "application/json", ".json");
        });

        it("should reject an HTML file named .png", async (): Promise<void> => {
            const html: Buffer = Buffer.from(
                "<!DOCTYPE html><html><script>alert(1)</script></html>"
            );
            await expectUnsupported(html, "image.png", "image/png");
        });

        it("should reject an SVG", async (): Promise<void> => {
            const svg: Buffer = Buffer.from(
                '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
            );
            await expectUnsupported(svg, "image.svg", "image/svg+xml");
        });

        it("should reject a .json file with invalid JSON", async (): Promise<void> => {
            await expectUnsupported(Buffer.from("{invalid"), "data.json", "application/json");
        });

        it("should reject a .txt file that isn't valid UTF-8", async (): Promise<void> => {
            const invalidUtf8: Buffer = Buffer.from([0x68, 0x69, 0xff, 0xfe]);
            await expectUnsupported(invalidUtf8, "notes.txt", "text/plain");
        });

        it("should reject a UTF-16 .txt file instead of storing it as .mp3", async (): Promise<void> => {
            const utf16: Buffer = Buffer.concat([
                Buffer.from([0xff, 0xfe]),
                Buffer.from("plain text\n", "utf16le")
            ]);
            await expectUnsupported(utf16, "notes.txt", "text/plain");
        });

        it("should reject a Latin-1 .txt file instead of storing it as .mp3", async (): Promise<void> => {
            const latin1: Buffer = Buffer.from("\u00ff\u00fb plain text \u00e9\n", "latin1");
            await expectUnsupported(latin1, "notes.txt", "text/plain");
        });

        it("should reject a Latin-1 .txt file instead of storing it as .aac", async (): Promise<void> => {
            const latin1: Buffer = Buffer.from("\u00ff\u00f1 caf\u00e9\n", "latin1");
            await expectUnsupported(latin1, "notes.txt", "text/plain");
        });

        it("should store a UTF-8 .txt file starting with ID3 as text", async (): Promise<void> => {
            await expectStored(Buffer.from("ID3 tag notes\n"), "notes.txt", "text/plain", ".txt");
        });

        it.each([
            ["BMW service log\n", "notes.txt", "text/plain", ".txt"],
            ["GIF89a was a good year\n", "notes.txt", "text/plain", ".txt"],
            ["%PDF export notes\n", "notes.md", "text/markdown", ".md"],
            ["fLaC encoder notes\n", "notes.csv", "text/csv", ".csv"],
            ["PK\u0003\u0004 zip header notes\n", "notes.txt", "text/plain", ".txt"]
        ])(
            "should store UTF-8 text starting %j as %s",
            async (
                text: string,
                fileName: string,
                mimeType: string,
                extension: string
            ): Promise<void> => {
                await expectStored(Buffer.from(text), fileName, mimeType, extension);
            }
        );

        it("should reject an MPEG Layer III file named .txt", async (): Promise<void> => {
            const frame: Buffer = Buffer.concat([
                Buffer.from([0xff, 0xfb, 0x90, 0x00]),
                Buffer.alloc(413)
            ]);
            await expectUnsupported(Buffer.concat([frame, frame]), "song.txt", "text/plain");
        });

        it("should reject a .txt file with NUL bytes", async (): Promise<void> => {
            await expectUnsupported(Buffer.from("hi\u0000there"), "notes.txt", "text/plain");
        });

        it("should reject a text file without an extension", async (): Promise<void> => {
            await expectUnsupported(Buffer.from("plain text"), "notes", "text/plain");
        });

        it("should accept a .json file that starts with a byte order mark", async (): Promise<void> => {
            await expectStored(
                Buffer.from('\ufeff{"key": "value"}'),
                "bom.json",
                "application/json",
                ".json"
            );
        });

        it("should accept a .json file at the validation limit", async (): Promise<void> => {
            await expectStored(
                jsonOfSize(UPLOAD_JSON_VALIDATION_MAX_BYTES),
                "limit.json",
                "application/json",
                ".json"
            );
        });

        it("should reject a .json file over the validation limit", async (): Promise<void> => {
            await expectUnsupported(
                jsonOfSize(UPLOAD_JSON_VALIDATION_MAX_BYTES + 1),
                "data.json",
                "application/json"
            );
        });

        it("should accept a .txt file with a multi-byte character split across read chunks", async (): Promise<void> => {
            await expectStored(
                Buffer.from(`${"a".repeat(64 * 1024 - 1)}\u00e9 tail`),
                "split.txt",
                "text/plain",
                ".txt"
            );
        });

        it("should reject a .txt file with invalid UTF-8 split across read chunks", async (): Promise<void> => {
            await expectUnsupported(
                Buffer.concat([Buffer.alloc(64 * 1024 - 1, "a"), Buffer.from([0xe2, 0x82, 0x41])]),
                "split.txt",
                "text/plain"
            );
        });

        it("should reject a .txt file that ends in a truncated UTF-8 sequence", async (): Promise<void> => {
            await expectUnsupported(
                Buffer.concat([Buffer.alloc(64 * 1024, "a"), Buffer.from([0xe2, 0x82])]),
                "truncated.txt",
                "text/plain"
            );
        });

        it("should reject a .txt file with a NUL byte after the first read chunk", async (): Promise<void> => {
            await expectUnsupported(
                Buffer.from(`${"a".repeat(70000)}\u0000tail`),
                "late-nul.txt",
                "text/plain"
            );
        });

        it("should refuse a .json file over the validation limit and stream a .txt file without reading either whole", async (): Promise<void> => {
            const fileTypeHelper: string = path.join(__dirname, "..", "helpers", "fileType");
            const detectWithReads = async (
                filePath: string,
                fileName: string = "data.json"
            ): Promise<string> => {
                const { stdout } = await promisify(execFile)(
                    process.execPath,
                    [
                        "-r",
                        "ts-node/register",
                        "-e",
                        `const fs = require("fs"); const readFile = fs.promises.readFile; let reads = 0; fs.promises.readFile = (...args) => (reads++, readFile(...args)); require(${JSON.stringify(fileTypeHelper)}).detectUploadType(process.argv[1], process.argv[2]).then((type) => console.log(type?.extension ?? "none", reads))`,
                        filePath,
                        fileName
                    ],
                    { env: { ...process.env, TS_NODE_TRANSPILE_ONLY: "true" } }
                );
                return stdout.trim();
            };
            const writeJson = (dir: string, size: number): string => {
                const filePath: string = path.join(dir, `${size}.json`);
                fs.writeFileSync(filePath, jsonOfSize(size));
                return filePath;
            };

            const dir: string = fs.mkdtempSync(path.join(os.tmpdir(), `json-${TestData.runId}-`));

            try {
                expect(
                    await detectWithReads(writeJson(dir, UPLOAD_JSON_VALIDATION_MAX_BYTES))
                ).toBe(".json 1");
                expect(
                    await detectWithReads(writeJson(dir, UPLOAD_JSON_VALIDATION_MAX_BYTES + 1))
                ).toBe("none 0");

                const textPath: string = path.join(dir, "large.txt");
                fs.writeFileSync(textPath, "a".repeat(UPLOAD_JSON_VALIDATION_MAX_BYTES * 2));
                expect(await detectWithReads(textPath, "large.txt")).toBe(".txt 0");
            } finally {
                fs.rmSync(dir, { recursive: true, force: true });
            }
        });
    });

    describe("GET /uploads", (): void => {
        const prefix: string = `list-${crypto.randomBytes(4).toString("hex")}-`;
        const uploads: any[] = [];
        let otherUpload: any;

        const createUpload = async (
            cookie: string,
            fileName: string,
            extraBytes: number,
            visibility: string = "private"
        ): Promise<any> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .post("/upload")
                .set("Cookie", cookie)
                .field("visibility", visibility)
                .attach("file", Buffer.concat([testPng, Buffer.alloc(extraBytes)]), fileName)
                .expect(201);

            return response.body.upload;
        };

        const listUploads = (query: string, cookie: string = authCookie): supertest.Test =>
            request(TestData.apiURL).get(`/uploads?${query}`).set("Cookie", cookie);

        const namesOf = (list: any[]): string[] =>
            list.map((upload: any): string => upload.originalFileName);

        beforeAll(async (): Promise<void> => {
            uploads.push(await createUpload(authCookie, `${prefix}B.png`, 20, "public"));
            uploads.push(await createUpload(authCookie, `${prefix}a.png`, 0));
            uploads.push(await createUpload(authCookie, `${prefix}c.png`, 10));
            uploads.push(await createUpload(authCookie, `${prefix}a.b*.png`, 30));
            uploads.push(await createUpload(authCookie, `${prefix}aXbbb.png`, 5));

            otherUpload = await createUpload(otherCookie, `${prefix}other.png`, 0);
        });

        afterAll(async (): Promise<void> => {
            for (const upload of uploads) {
                await request(TestData.apiURL)
                    .delete(`/upload/${upload.id}`)
                    .set("Cookie", authCookie);
            }

            if (otherUpload) {
                await request(TestData.apiURL)
                    .delete(`/upload/${otherUpload.id}`)
                    .set("Cookie", otherCookie);
            }
        });

        it("should reject the request when not authenticated", async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .get("/uploads")
                .expect(403);

            expect(response.body).toHaveProperty("error", Responses.notLoggedIn);
        });

        it("should list only the caller's uploads, newest first", async (): Promise<void> => {
            const response: supertest.Response = await listUploads(`q=${prefix}`)
                .expect("Content-Type", /json/)
                .expect(200);

            expect(response.body).toEqual({
                uploads: [...uploads].reverse().map(sameUpload),
                pagination: {
                    limit: 20,
                    page: 1,
                    total: 5,
                    pages: 1,
                    sortBy: "uploadedOn",
                    sortOrder: "desc"
                }
            });

            const otherResponse: supertest.Response = await listUploads(
                `q=${prefix}`,
                otherCookie
            ).expect(200);

            expect(otherResponse.body.uploads).toEqual([otherUpload].map(sameUpload));
            expect(otherResponse.body.pagination.total).toBe(1);
        });

        it("should filter by visibility", async (): Promise<void> => {
            const publicResponse: supertest.Response = await listUploads(
                `q=${prefix}&visibility=public`
            ).expect(200);

            expect(publicResponse.body.uploads).toEqual([uploads[0]].map(sameUpload));
            expect(publicResponse.body.pagination.total).toBe(1);

            const privateResponse: supertest.Response = await listUploads(
                `q=${prefix}&visibility=private`
            ).expect(200);

            expect(privateResponse.body.uploads).toEqual(
                uploads.slice(1).reverse().map(sameUpload)
            );
            expect(privateResponse.body.pagination.total).toBe(4);
        });

        it("should match q case-insensitively", async (): Promise<void> => {
            const response: supertest.Response = await listUploads(
                `q=${encodeURIComponent(`${prefix}A.PNG`)}`
            ).expect(200);

            expect(response.body.uploads).toEqual([uploads[1]].map(sameUpload));
        });

        it("should match regex characters in q literally", async (): Promise<void> => {
            const response: supertest.Response = await listUploads(
                `q=${encodeURIComponent(`${prefix}a.b*`)}`
            ).expect(200);

            expect(response.body.uploads).toEqual([uploads[3]].map(sameUpload));
            expect(response.body.pagination.total).toBe(1);
        });

        it("should sort by uploadedOn ascending", async (): Promise<void> => {
            const response: supertest.Response = await listUploads(
                `q=${prefix}&sortOrder=asc`
            ).expect(200);

            expect(response.body.uploads).toEqual(uploads.map(sameUpload));
        });

        it("should sort by originalFileName case-insensitively", async (): Promise<void> => {
            const expectedNames: string[] = [
                "a.b*.png",
                "a.png",
                "aXbbb.png",
                "B.png",
                "c.png"
            ].map((name: string): string => `${prefix}${name}`);

            const ascResponse: supertest.Response = await listUploads(
                `q=${prefix}&sortBy=originalFileName&sortOrder=asc`
            ).expect(200);

            expect(namesOf(ascResponse.body.uploads)).toEqual(expectedNames);
            expect(ascResponse.body.pagination).toMatchObject({
                sortBy: "originalFileName",
                sortOrder: "asc"
            });

            const descResponse: supertest.Response = await listUploads(
                `q=${prefix}&sortBy=originalFileName&sortOrder=desc`
            ).expect(200);

            expect(namesOf(descResponse.body.uploads)).toEqual([...expectedNames].reverse());
        });

        it("should sort by originalFileName with the en collation across pages", async (): Promise<void> => {
            const owner: TestUser = await createTestUser();
            const collatedNames: string[] = [
                "_u.txt",
                "10.txt",
                "9.txt",
                "a(b).txt",
                "Éa.txt",
                "éclair.txt",
                "same.txt",
                "same.txt",
                "SAME.txt",
                "ß.txt",
                "zebra.txt",
                "Zulu.txt"
            ];

            const insertedNames: string[] = [
                "zebra.txt",
                "same.txt",
                "9.txt",
                "Éa.txt",
                "same.txt",
                "_u.txt",
                "Zulu.txt",
                "SAME.txt",
                "a(b).txt",
                "ß.txt",
                "10.txt",
                "éclair.txt"
            ];

            for (const name of insertedNames) {
                const id: string = newObjectId();

                await createUserUpload({
                    id,
                    originalFileName: name,
                    uploadedBy: owner.id,
                    storedFileName: `${id}.txt`,
                    filePath: path.join(process.env.UPLOAD_DISK_DIRECTORY, owner.id, `${id}.txt`),
                    extension: ".txt",
                    fileSize: 1,
                    mimeType: "text/plain"
                });
            }

            const pageOf = async (
                sortOrder: string,
                page: number,
                route: string = "/uploads",
                cookie: string = owner.cookie
            ): Promise<string[]> =>
                namesOf(
                    (
                        await request(TestData.apiURL)
                            .get(
                                `${route}?sortBy=originalFileName&sortOrder=${sortOrder}&limit=5&page=${page}`
                            )
                            .set("Cookie", cookie)
                            .expect(200)
                    ).body.uploads
                );

            expect([
                ...(await pageOf("asc", 1)),
                ...(await pageOf("asc", 2)),
                ...(await pageOf("asc", 3))
            ]).toEqual(collatedNames);
            expect([
                ...(await pageOf("desc", 1)),
                ...(await pageOf("desc", 2)),
                ...(await pageOf("desc", 3))
            ]).toEqual([...collatedNames].reverse());
            expect(
                await pageOf(
                    "asc",
                    2,
                    `/admin/users/${owner.id}/uploads`,
                    TestData.superuser.cookie
                )
            ).toEqual(collatedNames.slice(5, 10));
        });

        it("should sort by fileSize", async (): Promise<void> => {
            const response: supertest.Response = await listUploads(
                `q=${prefix}&sortBy=fileSize&sortOrder=asc`
            ).expect(200);

            const sizes: number[] = response.body.uploads.map(
                (upload: any): number => upload.fileSize
            );
            expect(sizes).toEqual(
                [0, 5, 10, 20, 30].map((extra: number): number => testPng.length + extra)
            );
        });

        it("should page the filtered result", async (): Promise<void> => {
            const pageTwo: supertest.Response = await listUploads(
                `q=${prefix}&sortOrder=asc&limit=2&page=2`
            ).expect(200);

            expect(pageTwo.body).toEqual({
                uploads: uploads.slice(2, 4).map(sameUpload),
                pagination: {
                    limit: 2,
                    page: 2,
                    total: 5,
                    pages: 3,
                    sortBy: "uploadedOn",
                    sortOrder: "asc"
                }
            });

            const pageThree: supertest.Response = await listUploads(
                `q=${prefix}&sortOrder=asc&limit=2&page=3`
            ).expect(200);

            expect(pageThree.body.uploads).toEqual(uploads.slice(4).map(sameUpload));

            const pageFour: supertest.Response = await listUploads(
                `q=${prefix}&sortOrder=asc&limit=2&page=4`
            ).expect(200);

            expect(pageFour.body.uploads).toEqual([]);
        });

        it("should return an empty page for the largest page number", async (): Promise<void> => {
            const response: supertest.Response = await listUploads(
                `q=${prefix}&limit=50&page=${Number.MAX_SAFE_INTEGER}`
            ).expect(200);

            expect(response.body).toEqual({
                uploads: [],
                pagination: {
                    limit: 50,
                    page: Number.MAX_SAFE_INTEGER,
                    total: 5,
                    pages: 1,
                    sortBy: "uploadedOn",
                    sortOrder: "desc"
                }
            });
        });

        it.each([
            ["limit", "limit=0"],
            ["limit", "limit=51"],
            ["limit", "limit=1.5"],
            ["limit", "limit=abc"],
            ["limit", "limit=1&limit=2"],
            ["page", "page=0"],
            ["page", "page=-1"],
            ["page", "page=9007199254740992"],
            ["sortBy", "sortBy=addedOn"],
            ["sortOrder", "sortOrder=up"],
            ["visibility", "visibility=secret"],
            ["q", `q=${"a".repeat(101)}`],
            ["q", "q=%00"],
            ["q", "q=a%00b"]
        ])("should return 400 for an invalid %s (%s)", async (param: string, query: string) => {
            const response: supertest.Response = await listUploads(query)
                .expect("Content-Type", /json/)
                .expect(400);

            expect(response.body).toEqual({ error: Responses.invalidQuery(param) });
        });
    });
});

describe("Upload usage and quota API Tests", (): void => {
    let cookie: string;
    let userId: string;
    const uploadIds: string[] = [];

    const markdown: Buffer = Buffer.from("# Usage\n");

    const getUsage = async (): Promise<any> => {
        const response: supertest.Response = await request(TestData.apiURL)
            .get("/uploads/usage")
            .set("Cookie", cookie)
            .expect("Content-Type", /json/)
            .expect(200);

        return response.body;
    };

    const uploadAs = async (content: Buffer, fileName: string): Promise<any> => {
        const response: supertest.Response = await request(TestData.apiURL)
            .post("/upload")
            .set("Cookie", cookie)
            .attach("file", content, fileName)
            .expect(201);

        uploadIds.push(response.body.upload.id);

        return response.body.upload;
    };

    const deleteUploadAs = async (id: string): Promise<void> => {
        await request(TestData.apiURL).delete(`/upload/${id}`).set("Cookie", cookie).expect(200);
        uploadIds.splice(uploadIds.indexOf(id), 1);
    };

    const categoryOf = (usage: any, category: string): any =>
        usage.byCategory.find((entry: any) => entry.category === category);

    beforeAll(async (): Promise<void> => {
        const user: TestUser = await createTestUser("q");
        cookie = user.cookie;
        userId = user.id;
    });

    afterAll(async (): Promise<void> => {
        for (const id of [...uploadIds]) {
            await request(TestData.apiURL).delete(`/upload/${id}`).set("Cookie", cookie);
        }
    });

    describe("GET /uploads/usage", (): void => {
        it("should reject the request when not authenticated", async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .get("/uploads/usage")
                .expect(403);

            expect(response.body).toHaveProperty("error", Responses.notLoggedIn);
        });

        it("should return an empty usage for a new user", async (): Promise<void> => {
            const usage: any = await getUsage();

            expect(usage).toEqual({
                usedBytes: 0,
                quotaBytes: defaultUploadQuotaBytes,
                count: 0,
                maxCount: UPLOADS_PER_ACCOUNT,
                maxFileSizeBytes,
                allowedTypes: ALLOWED_UPLOAD_TYPES,
                byCategory: UPLOAD_CATEGORIES.map((category) => ({ category, bytes: 0, count: 0 }))
            });
        });

        it("should match the usage after two uploads and a delete", async (): Promise<void> => {
            const before: any = await getUsage();

            const image: any = await uploadAs(testPng, "usage.png");
            await uploadAs(markdown, "usage.md");

            const afterUploads: any = await getUsage();

            expect(afterUploads.usedBytes).toBe(
                before.usedBytes + testPng.length + markdown.length
            );
            expect(afterUploads.count).toBe(before.count + 2);
            expect(afterUploads.byCategory).toHaveLength(5);
            expect(afterUploads.byCategory.map((entry: any) => entry.category)).toEqual([
                ...UPLOAD_CATEGORIES
            ]);
            expect(categoryOf(afterUploads, "image")).toEqual({
                category: "image",
                bytes: categoryOf(before, "image").bytes + testPng.length,
                count: categoryOf(before, "image").count + 1
            });
            expect(categoryOf(afterUploads, "document")).toEqual({
                category: "document",
                bytes: categoryOf(before, "document").bytes + markdown.length,
                count: categoryOf(before, "document").count + 1
            });

            await deleteUploadAs(image.id);

            const afterDelete: any = await getUsage();

            expect(afterDelete.usedBytes).toBe(before.usedBytes + markdown.length);
            expect(afterDelete.count).toBe(before.count + 1);
            expect(categoryOf(afterDelete, "image")).toEqual(categoryOf(before, "image"));
        });

        it("should count legacy mime types as documents", async (): Promise<void> => {
            const before: any = await getUsage();
            const legacyId: string = newObjectId();

            await createUserUpload({
                id: legacyId,
                originalFileName: "legacy.svg",
                storedFileName: `${legacyId}.svg`,
                filePath: path.join(process.env.UPLOAD_DISK_DIRECTORY, userId, `${legacyId}.svg`),
                extension: ".svg",
                fileSize: 7,
                mimeType: "image/svg+xml",
                uploadedBy: userId
            });
            uploadIds.push(legacyId);

            const usage: any = await getUsage();

            expect(categoryOf(usage, "document").bytes).toBe(
                categoryOf(before, "document").bytes + 7
            );
            expect(categoryOf(usage, "image")).toEqual(categoryOf(before, "image"));

            await deleteUploadAs(legacyId.toString());
        });
    });

    describe("POST /upload quota", (): void => {
        it("should return 413 and remove the file when over the quota", async (): Promise<void> => {
            const { usedBytes }: any = await getUsage();
            const quotaBytes: number = usedBytes + testPng.length - 1;

            await updateStoredUser(userId, (f) => [f.uploadQuotaBytes.set(quotaBytes)]);

            expect((await getUsage()).quotaBytes).toBe(quotaBytes);

            const filesBefore: string[] = listUserUploadDir(userId);

            const response: supertest.Response = await request(TestData.apiURL)
                .post("/upload")
                .set("Cookie", cookie)
                .attach("file", testPng, "over-quota.png")
                .expect("Content-Type", /json/)
                .expect(413);

            expect(response.body).toEqual({ error: Responses.UserUploads.quotaExceeded });
            expect(listUserUploadDir(userId)).toEqual(filesBefore);
            expect((await getUsage()).usedBytes).toBe(usedBytes);
        });

        it("should return 413 for an over-quota file before checking its type", async (): Promise<void> => {
            const { usedBytes }: any = await getUsage();

            await updateStoredUser(userId, (f) => [f.uploadQuotaBytes.set(usedBytes)]);

            const filesBefore: string[] = listUserUploadDir(userId);

            const response: supertest.Response = await request(TestData.apiURL)
                .post("/upload")
                .set("Cookie", cookie)
                .attach("file", Buffer.from("MZ not an allowed type"), "program.exe")
                .expect("Content-Type", /json/)
                .expect(413);

            expect(response.body).toEqual({ error: Responses.UserUploads.quotaExceeded });
            expect(listUserUploadDir(userId)).toEqual(filesBefore);
        });

        it("should accept an upload that fits the quota exactly", async (): Promise<void> => {
            const { usedBytes }: any = await getUsage();

            await updateStoredUser(userId, (f) => [
                f.uploadQuotaBytes.set(usedBytes + testPng.length)
            ]);

            await uploadAs(testPng, "exact-quota.png");
        });

        it("should not expose the quota field on GET /user", async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .get("/user")
                .set("Cookie", cookie)
                .expect(200);

            expect(response.body).not.toHaveProperty("uploadQuotaBytes");
        });
    });
});

describe("Parallel uploads against the quota", (): void => {
    const twelveBytes: Buffer = Buffer.from("twelve bytes");
    const parallelUploads: number = 6;
    const racers: Map<number, TestUser> = new Map();

    const getUsage = async (cookie: string): Promise<any> => {
        const response: supertest.Response = await request(TestData.apiURL)
            .get("/uploads/usage")
            .set("Cookie", cookie)
            .expect(200);

        return response.body;
    };

    beforeAll(async (): Promise<void> => {
        for (const room of [1, 2]) {
            const racer: TestUser = await createTestUser("race");
            const { usedBytes }: any = await getUsage(racer.cookie);

            await request(TestData.apiURL)
                .patch(`/admin/users/${racer.id}/upload-quota`)
                .set("Cookie", TestData.superuser.cookie)
                .send({ quotaBytes: usedBytes + room * twelveBytes.length })
                .expect(200);

            racers.set(room, racer);
        }
    });

    it.each([1, 2])(
        "should accept exactly the %i uploads that fit",
        async (room: number): Promise<void> => {
            const racer: TestUser = racers.get(room);

            const responses: supertest.Response[] = await Promise.all(
                Array.from({ length: parallelUploads }, (_, index: number) =>
                    request(TestData.apiURL)
                        .post("/upload")
                        .set("Cookie", racer.cookie)
                        .attach("file", twelveBytes, `race-${index}.txt`)
                )
            );
            const statuses: number[] = responses
                .map((response) => response.status)
                .sort((a, b) => a - b);

            expect(statuses).toEqual([
                ...Array(room).fill(201),
                ...Array(parallelUploads - room).fill(413)
            ]);

            const usage: any = await getUsage(racer.cookie);

            expect(usage.usedBytes).toBe(usage.quotaBytes);
            expect(listUserUploadDir(racer.id)).toHaveLength(usage.count);
        }
    );
});

describe("Uploads against the per-account cap", (): void => {
    const parallelUploads: number = 6;
    const marker: string = randomHex(6);
    let user: TestUser;

    const getUsage = async (): Promise<any> => {
        const response: supertest.Response = await request(TestData.apiURL)
            .get("/uploads/usage")
            .set("Cookie", user.cookie)
            .expect(200);

        return response.body;
    };

    const uploadAs = (fileName: string): supertest.Test =>
        request(TestData.apiURL)
            .post("/upload")
            .set("Cookie", user.cookie)
            .attach("file", testPng, fileName);

    const seedUploads = (count: number): Promise<number> => {
        const now: Date = new Date();

        return db.orm.useruploads.createAndCount(
            Array.from({ length: count }, () => {
                const id: string = newObjectId();

                return {
                    id,
                    originalFileName: `cap-${marker}-${id}.txt`,
                    uploadedBy: user.id,
                    storedFileName: `${id}.txt`,
                    filePath: path.join(process.env.UPLOAD_DISK_DIRECTORY, user.id, `${id}.txt`),
                    extension: ".txt",
                    fileSize: 0,
                    mimeType: "text/plain",
                    visibility: "private",
                    uploadedOn: now,
                    updatedOn: now
                };
            })
        );
    };

    const fillToCap = async (): Promise<void> => {
        const missing: number = UPLOADS_PER_ACCOUNT - (await getUsage()).count;

        if (missing > 0) {
            await seedUploads(missing);
        }

        expect((await getUsage()).count).toBe(UPLOADS_PER_ACCOUNT);
    };

    beforeAll(async (): Promise<void> => {
        user = await createTestUser("cap");

        expect(await seedUploads(UPLOADS_PER_ACCOUNT - 1)).toBe(UPLOADS_PER_ACCOUNT - 1);
        expect((await getUsage()).count).toBe(UPLOADS_PER_ACCOUNT - 1);
    });

    it("should accept exactly one of parallel uploads one below the cap", async (): Promise<void> => {
        const responses: supertest.Response[] = await Promise.all(
            Array.from({ length: parallelUploads }, (_, index: number) =>
                uploadAs(`cap-race-${index}.png`)
            )
        );
        const refused: supertest.Response[] = responses.filter(
            (response) => response.status !== 201
        );

        expect(refused).toHaveLength(parallelUploads - 1);

        for (const response of refused) {
            expect(response.status).toBe(409);
            expect(response.body).toEqual({ error: Responses.UserUploads.tooManyUploads });
        }

        expect((await getUsage()).count).toBe(UPLOADS_PER_ACCOUNT);
        expect(listUserUploadDir(user.id)).toHaveLength(1);
    });

    it("should refuse an upload at the cap and remove its file", async (): Promise<void> => {
        await fillToCap();

        const filesBefore: string[] = listUserUploadDir(user.id);

        const response: supertest.Response = await uploadAs("over-cap.png")
            .expect("Content-Type", /json/)
            .expect(409);

        expect(response.body).toEqual({ error: Responses.UserUploads.tooManyUploads });
        expect(listUserUploadDir(user.id)).toEqual(filesBefore);
        expect((await getUsage()).count).toBe(UPLOADS_PER_ACCOUNT);
    });

    it("should refuse inside the upload lock before saving the record", async (): Promise<void> => {
        await fillToCap();

        const uploadId: string = newObjectId();
        const filePath: string = path.join(
            process.env.UPLOAD_DISK_DIRECTORY,
            user.id,
            `${uploadId}.png`
        );
        await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
        await fs.promises.writeFile(filePath, testPng);

        const req = {
            identity: { _id: user.id },
            headers: {},
            cookies: { [sessionCookie]: sessionTokenOf(user.cookie) },
            body: {},
            uploadId,
            uploadType: { extension: ".png", mimeType: "image/png" },
            file: {
                path: filePath,
                size: testPng.length,
                originalname: "in-lock.png",
                filename: `${uploadId}.png`
            }
        } as unknown as express.Request;
        const res = { status: jest.fn(), json: jest.fn() };
        res.status.mockReturnValue(res);
        res.json.mockReturnValue(res);
        const next: jest.Mock = jest.fn();
        const createSpy = jest.spyOn(userUploadsDatabase, "createUserUpload");

        try {
            await uploadFile(req, res as unknown as express.Response, next);

            expect(createSpy).not.toHaveBeenCalled();
        } finally {
            createSpy.mockRestore();
        }

        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(409);
        expect(res.json).toHaveBeenCalledWith({ error: Responses.UserUploads.tooManyUploads });
        expect(await db.orm.useruploads.where({ id: uploadId }).first()).toBeNull();
        expect(fs.existsSync(filePath)).toBe(false);
        expect((await getUsage()).count).toBe(UPLOADS_PER_ACCOUNT);
    });
});

describe("POST /upload rechecking the login once the file is stored", (): void => {
    const commit = async (
        user: TestUser,
        credentials: { headers?: object; cookies?: object }
    ): Promise<{ status: number; uploadId: string; filePath: string }> => {
        const uploadId: string = newObjectId();
        const filePath: string = path.join(
            process.env.UPLOAD_DISK_DIRECTORY,
            user.id,
            `${uploadId}.png`
        );
        await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
        await fs.promises.writeFile(filePath, testPng);

        const req = {
            identity: { _id: user.id },
            headers: {},
            cookies: {},
            ...credentials,
            body: {},
            uploadId,
            uploadType: { extension: ".png", mimeType: "image/png" },
            file: {
                path: filePath,
                size: testPng.length,
                originalname: "recheck.png",
                filename: `${uploadId}.png`
            }
        } as unknown as express.Request;
        const res = { status: jest.fn(), json: jest.fn() };
        res.status.mockReturnValue(res);
        res.json.mockReturnValue(res);
        const next: jest.Mock = jest.fn();

        await uploadFile(req, res as unknown as express.Response, next);

        expect(next).not.toHaveBeenCalled();
        return { status: res.status.mock.calls[0][0], uploadId, filePath };
    };

    const expectRolledBack = async ({
        status,
        uploadId,
        filePath
    }: {
        status: number;
        uploadId: string;
        filePath: string;
    }): Promise<void> => {
        expect(status).toBe(403);
        expect(await db.orm.useruploads.where({ id: uploadId }).first()).toBeNull();
        expect(fs.existsSync(filePath)).toBe(false);
    };

    const withKey = async (
        user: TestUser,
        key: Record<string, unknown> = {}
    ): Promise<{ headers: object }> => {
        const token: string = createApiKeyToken();
        await updateStoredUser(user.id, (f) => [
            f("authentication.apiKeys").set([
                {
                    id: randomHex(16),
                    name: "recheck",
                    hash: hashApiKey(token),
                    hint: token.slice(-4),
                    scopes: ["uploads:write"],
                    createdAt: new Date(),
                    expiresAt: null as Date | null,
                    lastUsedAt: null as Date | null,
                    ...key
                }
            ])
        ]);

        return { headers: { authorization: `Bearer ${token}` } };
    };

    it("should keep an upload whose session or key still holds", async (): Promise<void> => {
        const user: TestUser = await createTestUser("rck");

        for (const credentials of [
            { cookies: { [sessionCookie]: sessionTokenOf(user.cookie) } },
            await withKey(user)
        ]) {
            const { status, uploadId } = await commit(user, credentials);

            expect(status).toBe(201);
            expect(await db.orm.useruploads.where({ id: uploadId }).first()).not.toBeNull();
        }
    });

    it("should roll back an upload whose session ended meanwhile", async (): Promise<void> => {
        const user: TestUser = await createTestUser("rck");
        const other: TestUser = await createTestUser("rck");

        for (const token of [randomHex(32), sessionTokenOf(other.cookie)]) {
            await expectRolledBack(await commit(user, { cookies: { [sessionCookie]: token } }));
        }
    });

    it("should not take the session cookie instead of a dead key", async (): Promise<void> => {
        const user: TestUser = await createTestUser("rck");
        const { headers } = await withKey(user);
        await updateStoredUser(user.id, (f) => [f("authentication.apiKeys").unset()]);

        await expectRolledBack(
            await commit(user, {
                headers,
                cookies: { [sessionCookie]: sessionTokenOf(user.cookie) }
            })
        );
    });

    test.each([
        ["expired", { expiresAt: new Date(Date.now() - 1000) }],
        ["without uploads:write", { scopes: ["uploads:read"] }]
    ])(
        "should roll back an upload whose key is %s",
        async (_: string, key: Record<string, unknown>): Promise<void> => {
            const user: TestUser = await createTestUser("rck");

            await expectRolledBack(await commit(user, await withKey(user, key)));
        }
    );

    it("should roll back an upload whose account was suspended or whose key belongs to another account", async (): Promise<void> => {
        const user: TestUser = await createTestUser("rck");
        const other: TestUser = await createTestUser("rck");

        await expectRolledBack(await commit(user, await withKey(other)));

        const credentials = await withKey(user);
        await updateStoredUser(user.id, (f) => [f.suspendedAt.set(new Date())]);
        await expectRolledBack(await commit(user, credentials));
    });
});

describe("GET /uploads sorted by name with long legacy names", (): void => {
    it("should break ties between names sharing their first characters by id", async (): Promise<void> => {
        const owner: TestUser = await createTestUser();
        const prefix: string = "n".repeat(UPLOAD_FILE_NAME_MAX_LENGTH);
        const ids: string[] = [];

        for (const name of [`${prefix}b.txt`, `${prefix}a.txt`]) {
            const id: string = newObjectId();

            await createUserUpload({
                id,
                originalFileName: name,
                uploadedBy: owner.id,
                storedFileName: `${id}.txt`,
                filePath: path.join(process.env.UPLOAD_DISK_DIRECTORY, owner.id, `${id}.txt`),
                extension: ".txt",
                fileSize: 1,
                mimeType: "text/plain"
            });
            ids.push(id);
        }

        const idsSorted = async (sortOrder: string): Promise<string[]> =>
            (
                await request(TestData.apiURL)
                    .get(`/uploads?sortBy=originalFileName&sortOrder=${sortOrder}`)
                    .set("Cookie", owner.cookie)
                    .expect(200)
            ).body.uploads.map((upload: any) => upload.id);

        expect(await idsSorted("asc")).toEqual(ids);
        expect(await idsSorted("desc")).toEqual([...ids].reverse());
    });
});

describe("GET /uploads/access", (): void => {
    let owner: TestUser;
    let other: TestUser;
    let publicUpload: any;
    let privateUpload: any;
    let otherPrivateUpload: any;
    let flippedUpload: any;
    let renamedUpload: any;

    const uploadAs = async (cookie: string, fileName: string, visibility: string): Promise<any> => {
        const response: supertest.Response = await request(TestData.apiURL)
            .post("/upload")
            .set("Cookie", cookie)
            .field("visibility", visibility)
            .attach("file", testPng, fileName);

        expect(response.status).toBe(201);

        return response.body.upload;
    };

    const accessPathOf = (upload: any): string => new URL(upload.url).pathname;

    const accessUriOf = (upload: any): string => {
        const url: URL = new URL(upload.url);
        return `${url.pathname}${url.search}`;
    };

    const checkAccess = (originalUri: string, cookie?: string): supertest.Test => {
        const accessRequest: supertest.Test = request(TestData.apiURL)
            .get("/uploads/access")
            .set("X-Original-URI", originalUri);

        return cookie ? accessRequest.set("Cookie", cookie) : accessRequest;
    };

    const listedUpload = async (path: string, cookie: string, id: string): Promise<any> => {
        const response: supertest.Response = await request(TestData.apiURL)
            .get(path)
            .set("Cookie", cookie)
            .expect(200);

        return response.body.uploads.find((upload: any): boolean => upload.id === id);
    };

    beforeAll(async (): Promise<void> => {
        owner = await createTestUser("acc");
        other = await createTestUser("acc");

        publicUpload = await uploadAs(owner.cookie, "my café (1).png", "public");
        privateUpload = await uploadAs(owner.cookie, "private.png", "private");
        otherPrivateUpload = await uploadAs(other.cookie, "other-private.png", "private");
        flippedUpload = await uploadAs(owner.cookie, "flipped.png", "public");
        renamedUpload = await uploadAs(owner.cookie, "to-rename.png", "private");
    });

    afterAll(async (): Promise<void> => {
        for (const upload of [publicUpload, privateUpload, flippedUpload, renamedUpload]) {
            if (upload) {
                await request(TestData.apiURL)
                    .delete(`/upload/${upload.id}`)
                    .set("Cookie", owner.cookie);
            }
        }

        if (otherPrivateUpload) {
            await request(TestData.apiURL)
                .delete(`/upload/${otherPrivateUpload.id}`)
                .set("Cookie", other.cookie);
        }
    });

    it("should allow a public upload anonymously with its headers", async (): Promise<void> => {
        const response: supertest.Response = await checkAccess(accessPathOf(publicUpload)).expect(
            204
        );

        expect(publicUpload.url).not.toContain("?");
        expect(publicUpload.originalFileName).toBe("my café (1).png");
        expect(response.headers["x-upload-visibility"]).toBe("public");
        expect(response.headers["x-upload-filename"]).toBe("UTF-8''my%20caf%C3%A9%20%281%29.png");
    });

    it("should ignore the query string of a public upload", async (): Promise<void> => {
        await checkAccess(`${accessPathOf(publicUpload)}?download=1&v=2`).expect(204);
    });

    it("should allow a private upload at its signed URL", async (): Promise<void> => {
        const response: supertest.Response = await checkAccess(accessUriOf(privateUpload)).expect(
            204
        );

        expect(response.headers["x-upload-visibility"]).toBe("private");
        expect(response.headers["x-upload-filename"]).toBe("UTF-8''private.png");
    });

    it("should allow a private upload at a URL signed until later", async (): Promise<void> => {
        const expires: number = Math.floor(Date.now() / 1000) + 60;

        await checkAccess(signUploadPath(accessPathOf(privateUpload), expires)).expect(204);
    });

    it("should sign private URLs in every upload response", async (): Promise<void> => {
        const details: supertest.Response = await request(TestData.apiURL)
            .get(`/upload/${renamedUpload.id}`)
            .set("Cookie", owner.cookie)
            .expect(200);
        const patched: supertest.Response = await request(TestData.apiURL)
            .patch(`/upload/${renamedUpload.id}`)
            .set("Cookie", owner.cookie)
            .send({ originalFileName: "renamed.png" })
            .expect(200);
        const responses: any[] = [
            details.body.upload,
            patched.body.upload,
            await listedUpload("/uploads", owner.cookie, renamedUpload.id),
            await listedUpload(
                `/admin/users/${owner.id}/uploads`,
                TestData.superuser.cookie,
                renamedUpload.id
            )
        ];

        for (const upload of responses) {
            expect(upload.url).toEqual(sameUpload(renamedUpload).url);
            await checkAccess(accessUriOf(upload)).expect(204);
        }

        expect(await listedUpload("/uploads", owner.cookie, publicUpload.id)).toEqual(publicUpload);
    });

    it("should allow another user's private upload at the URL the superuser gets", async (): Promise<void> => {
        const upload: any = await listedUpload(
            `/admin/users/${other.id}/uploads`,
            TestData.superuser.cookie,
            otherPrivateUpload.id
        );

        const response: supertest.Response = await checkAccess(accessUriOf(upload)).expect(204);

        expect(response.headers["x-upload-visibility"]).toBe("private");
    });

    it("should deny a private upload anonymously", async (): Promise<void> => {
        const response: supertest.Response = await checkAccess(accessPathOf(privateUpload)).expect(
            403
        );

        expect(response.headers).not.toHaveProperty("x-upload-visibility");
    });

    it.each([
        ["its owner", (): string => owner.cookie],
        ["the superuser", (): string => TestData.superuser.cookie]
    ])(
        "should deny a private upload without a signature to %s's cookie",
        async (_: string, cookieOf: () => string): Promise<void> => {
            await checkAccess(accessPathOf(privateUpload), cookieOf()).expect(403);
        }
    );

    it.each([
        ["without sig", (uri: string) => uri.replace(/&sig=.*$/, "")],
        ["without expires", (uri: string) => uri.replace(/expires=\d+&/, "")],
        [
            "with a tampered sig",
            (uri: string) =>
                uri.replace(
                    /sig=(.)/,
                    (_: string, first: string) => `sig=${first === "A" ? "B" : "A"}`
                )
        ],
        [
            "with a later expires",
            (uri: string) =>
                uri.replace(
                    /expires=(\d+)/,
                    (_: string, expires: string) => `expires=${Number(expires) + 1}`
                )
        ],
        ["with a non-numeric expires", (uri: string) => uri.replace(/expires=\d+/, "expires=x")],
        ["with a sig in hex", (uri: string) => uri.replace(/sig=.*$/, `sig=${randomHex(32)}`)]
    ])(
        "should deny a private upload's URL %s",
        async (_: string, toTampered: (uri: string) => string): Promise<void> => {
            const tampered: string = toTampered(accessUriOf(privateUpload));

            expect(tampered).not.toBe(accessUriOf(privateUpload));
            await checkAccess(tampered).expect(403);
        }
    );

    it("should deny an expired signed URL", async (): Promise<void> => {
        const expires: number = Math.floor(Date.now() / 1000) - 1;

        await checkAccess(signUploadPath(accessPathOf(privateUpload), expires)).expect(403);
    });

    it("should deny a private upload with another upload's signature", async (): Promise<void> => {
        const signedQuery: string = new URL(privateUpload.url).search;

        await checkAccess(`${accessPathOf(otherPrivateUpload)}${signedQuery}`).expect(403);
    });

    it("should deny the old public URL once an upload is made private", async (): Promise<void> => {
        await checkAccess(accessPathOf(flippedUpload)).expect(204);

        const response: supertest.Response = await request(TestData.apiURL)
            .patch(`/upload/${flippedUpload.id}`)
            .set("Cookie", owner.cookie)
            .send({ visibility: "private" })
            .expect(200);

        await checkAccess(accessPathOf(flippedUpload)).expect(403);
        await checkAccess(accessUriOf(response.body.upload)).expect(204);
    });

    it("should deny an upload under another user's folder", async (): Promise<void> => {
        await checkAccess(
            `/useruploads/${other.id}/${publicUpload.id}${publicUpload.extension}`
        ).expect(403);
    });

    it("should deny an upload with the wrong extension", async (): Promise<void> => {
        await checkAccess(accessPathOf(publicUpload).replace(/\.png$/, ".jpg")).expect(403);
    });

    it("should deny an unknown upload ID", async (): Promise<void> => {
        const unknownId: string = newObjectId();

        await checkAccess(accessPathOf(publicUpload).replace(publicUpload.id, unknownId)).expect(
            403
        );
    });

    it("should deny the temporary file of an upload", async (): Promise<void> => {
        await checkAccess(accessPathOf(publicUpload).replace(/\.png$/, "~partial")).expect(403);
    });

    it("should deny a request without X-Original-URI", async (): Promise<void> => {
        await request(TestData.apiURL).get("/uploads/access").expect(403);
    });

    it.each([
        ["a path outside /useruploads", (uri: string) => uri.replace("/useruploads/", "/uploads/")],
        ["an upper case extension", (uri: string) => uri.replace(/\.png$/, ".PNG")],
        ["a short upload ID", (uri: string) => uri.replace(/[0-9a-f]{24}(\.png)$/, "abc$1")],
        ["a trailing path segment", (uri: string) => `${uri}/../x.png`],
        ["a percent-encoded path", (uri: string) => uri.replace(/\.png$/, "%2epng")]
    ])("should deny %s", async (_: string, toMalformed: (uri: string) => string): Promise<void> => {
        await checkAccess(toMalformed(accessPathOf(publicUpload))).expect(403);
    });
});

describe("DELETE /user uploads", (): void => {
    let user: TestUser;
    let upload: any;

    beforeAll(async (): Promise<void> => {
        user = await createTestUser("del");

        const uploadResponse: supertest.Response = await request(TestData.apiURL)
            .post("/upload")
            .set("Cookie", user.cookie)
            .field("visibility", "public")
            .attach("file", testPng, "deleted-user.png")
            .expect(201);

        upload = uploadResponse.body.upload;
    });

    it("should remove the user's upload folder and records", async (): Promise<void> => {
        expect(fs.existsSync(uploadDiskPathOf(user.id, upload))).toBe(true);

        await request(TestData.apiURL)
            .delete("/user")
            .set("Cookie", user.cookie)
            .send({ password: user.password })
            .expect("Content-Type", /json/)
            .expect(200);

        expect(fs.existsSync(path.join(process.env.UPLOAD_DISK_DIRECTORY, user.id))).toBe(false);

        await request(TestData.apiURL)
            .get("/uploads/access")
            .set("X-Original-URI", new URL(upload.url).pathname)
            .expect(403);
    });
});

describe("DELETE /user during an upload", (): void => {
    let deletedBeforeFile: TestUser;
    let deletedDuringFile: TestUser;
    let deletedBeforeUnsupported: TestUser;
    let deletedBeforeInvalidVisibility: TestUser;
    let deletedBeforeTooLarge: TestUser;
    let deletedBeforeAbort: TestUser;

    interface StreamedUpload {
        boundary: string;
        uploadRequest: http.ClientRequest;
        uploadResponse: Promise<{ status: number; text: string }>;
    }

    const readResponse = (
        response: http.IncomingMessage
    ): Promise<{ status: number; text: string }> =>
        new Promise((resolve, reject): void => {
            let text: string = "";
            response.setEncoding("utf8");
            response.on("data", (chunk: string): void => {
                text += chunk;
            });
            response.on("end", (): void => resolve({ status: response.statusCode, text }));
            response.on("error", reject);
        });

    const startUpload = (cookie: string, visibility: string = "public"): StreamedUpload => {
        const boundary: string = `vb2007-${randomHex(8)}`;
        const uploadRequest: http.ClientRequest = http.request(`${TestData.apiURL}/upload`, {
            method: "POST",
            headers: {
                Cookie: cookie,
                "Content-Type": `multipart/form-data; boundary=${boundary}`
            }
        });
        let hasReplied: boolean = false;
        const uploadResponse: Promise<{ status: number; text: string }> = new Promise(
            (resolve, reject): void => {
                uploadRequest.on("response", (response: http.IncomingMessage): void => {
                    hasReplied = true;
                    readResponse(response).then(resolve, reject);
                });
                uploadRequest.on("error", (error: Error): void => {
                    if (!hasReplied) {
                        reject(error);
                    }
                });
            }
        );

        uploadRequest.write(
            `--${boundary}\r\nContent-Disposition: form-data; name="visibility"\r\n\r\n${visibility}\r\n`
        );

        return { boundary, uploadRequest, uploadResponse };
    };

    const writeFilePartHeader = (
        { boundary, uploadRequest }: StreamedUpload,
        fileName: string = "streamed.png",
        contentType: string = "image/png"
    ): void => {
        uploadRequest.write(
            `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: ${contentType}\r\n\r\n`
        );
    };

    const finishUpload = ({ boundary, uploadRequest }: StreamedUpload, rest: Buffer): void => {
        uploadRequest.write(rest);
        uploadRequest.end(`\r\n--${boundary}--\r\n`);
    };

    const deleteUserAs = async (user: TestUser): Promise<void> => {
        await request(TestData.apiURL)
            .delete("/user")
            .set("Cookie", user.cookie)
            .send({ password: user.password })
            .expect(200);
    };

    const startUploadThenDeleteUser = async (
        user: TestUser,
        visibility?: string
    ): Promise<StreamedUpload> => {
        const upload: StreamedUpload = startUpload(user.cookie, visibility);

        await new Promise((resolve) => setTimeout(resolve, 1000));
        await deleteUserAs(user);

        return upload;
    };

    const waitUntil = async (
        condition: () => boolean,
        timeoutMs: number = 10000
    ): Promise<void> => {
        const deadline: number = Date.now() + timeoutMs;

        while (!condition() && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
    };

    const expectRefusedWithoutLeftovers = async (
        user: TestUser,
        { uploadResponse }: StreamedUpload,
        expectedStatus: number = 403,
        expectedError: string = Responses.notLoggedIn
    ): Promise<void> => {
        const { status, text } = await uploadResponse;

        expect(status).toBe(expectedStatus);
        expect(JSON.parse(text)).toEqual({ error: expectedError });
        expect((await countOwnedContent(user.id)).uploads).toBe(0);
        expect(fs.existsSync(path.join(process.env.UPLOAD_DISK_DIRECTORY, user.id))).toBe(false);
    };

    beforeAll(async (): Promise<void> => {
        [
            deletedBeforeFile,
            deletedDuringFile,
            deletedBeforeUnsupported,
            deletedBeforeInvalidVisibility,
            deletedBeforeTooLarge,
            deletedBeforeAbort
        ] = await Promise.all([
            createTestUser("delup"),
            createTestUser("delup"),
            createTestUser("delup"),
            createTestUser("delup"),
            createTestUser("delup"),
            createTestUser("delup")
        ]);
    });

    it("should refuse an upload whose user was deleted before its file part", async (): Promise<void> => {
        const upload: StreamedUpload = await startUploadThenDeleteUser(deletedBeforeFile);

        writeFilePartHeader(upload);
        finishUpload(upload, testPng);

        await expectRefusedWithoutLeftovers(deletedBeforeFile, upload);
    });

    it("should refuse an upload whose user was deleted while its file streamed", async (): Promise<void> => {
        const upload: StreamedUpload = startUpload(deletedDuringFile.cookie);

        writeFilePartHeader(upload);
        upload.uploadRequest.write(testPng.subarray(0, 8));

        await waitUntil((): boolean => listUserUploadDir(deletedDuringFile.id).length > 0);
        await deleteUserAs(deletedDuringFile);

        finishUpload(upload, testPng.subarray(8));

        await expectRefusedWithoutLeftovers(deletedDuringFile, upload);
    });

    it("should remove the folder of a deleted user's upload with an unsupported type", async (): Promise<void> => {
        const upload: StreamedUpload = await startUploadThenDeleteUser(deletedBeforeUnsupported);

        writeFilePartHeader(upload, "program.exe", "application/octet-stream");
        finishUpload(upload, Buffer.from("MZ not an allowed type"));

        await expectRefusedWithoutLeftovers(
            deletedBeforeUnsupported,
            upload,
            415,
            Responses.UserUploads.unsupportedFileType
        );
    });

    it("should remove the folder of a deleted user's upload with an invalid visibility", async (): Promise<void> => {
        const upload: StreamedUpload = await startUploadThenDeleteUser(
            deletedBeforeInvalidVisibility,
            "secret"
        );

        writeFilePartHeader(upload);
        finishUpload(upload, testPng);

        await expectRefusedWithoutLeftovers(
            deletedBeforeInvalidVisibility,
            upload,
            400,
            Responses.UserUploads.invalidVisibility
        );
    });

    it("should remove the folder of a deleted user's upload that is too large", async (): Promise<void> => {
        const upload: StreamedUpload = await startUploadThenDeleteUser(deletedBeforeTooLarge);

        writeFilePartHeader(upload);
        finishUpload(upload, Buffer.alloc(maxFileSizeBytes + 1));

        await expectRefusedWithoutLeftovers(
            deletedBeforeTooLarge,
            upload,
            413,
            Responses.UserUploads.fileTooLarge(maxFileSizeBytes)
        );
    });

    it("should remove the folder of a deleted user's upload that was aborted", async (): Promise<void> => {
        const upload: StreamedUpload = await startUploadThenDeleteUser(deletedBeforeAbort);
        const userUploadDir: string = path.join(
            process.env.UPLOAD_DISK_DIRECTORY,
            deletedBeforeAbort.id
        );

        upload.uploadResponse.catch((): void => undefined);
        writeFilePartHeader(upload);
        upload.uploadRequest.write(testPng.subarray(0, 8));

        await waitUntil((): boolean => listUserUploadDir(deletedBeforeAbort.id).length > 0);
        upload.uploadRequest.destroy();

        await waitUntil((): boolean => !fs.existsSync(userUploadDir));

        expect(fs.existsSync(userUploadDir)).toBe(false);
    });
});

describe("Uploads without a stored visibility", (): void => {
    const fileName: string = `legacy-${randomHex(6)}.png`;
    let owner: TestUser;
    let legacyUpload: any;

    const listAs = (cookie: string, route: string, visibility: string): supertest.Test =>
        request(TestData.apiURL)
            .get(`${route}?q=${fileName}&visibility=${visibility}`)
            .set("Cookie", cookie)
            .expect(200);

    beforeAll(async (): Promise<void> => {
        owner = await createTestUser();

        const response: supertest.Response = await request(TestData.apiURL)
            .post("/upload")
            .set("Cookie", owner.cookie)
            .attach("file", testPng, fileName)
            .expect(201);

        legacyUpload = response.body.upload;

        await firstOf(
            db.query
                .from("useruploads")
                .match(idIs(legacyUpload.id))
                .updateOne((f) => [f.visibility.unset()])
        );
    });

    it.each([
        ["GET /uploads", (): string => owner.cookie, (): string => "/uploads"],
        [
            "GET /admin/uploads",
            (): string => TestData.superuser.cookie,
            (): string => "/admin/uploads"
        ],
        [
            "GET /admin/users/:id/uploads",
            (): string => TestData.superuser.cookie,
            (): string => `/admin/users/${owner.id}/uploads`
        ]
    ])(
        "should list them as private in %s",
        async (_name: string, cookieOf: () => string, routeOf: () => string): Promise<void> => {
            const privateResponse: supertest.Response = await listAs(
                cookieOf(),
                routeOf(),
                "private"
            );

            expect(privateResponse.body.uploads).toEqual([
                expect.objectContaining(sameUpload(legacyUpload))
            ]);
            expect(privateResponse.body.pagination.total).toBe(1);

            const publicResponse: supertest.Response = await listAs(
                cookieOf(),
                routeOf(),
                "public"
            );

            expect(publicResponse.body.uploads).toEqual([]);
            expect(publicResponse.body.pagination.total).toBe(0);
        }
    );
});

describe("Default upload file size limit set by the superuser", (): void => {
    const storedLimitBytes: number = 1000;

    const handleUploadOf = async (contentLength: number) => {
        const req = {
            get: (): string => String(contentLength),
            identity: { _id: newObjectId() },
            socket: new EventEmitter()
        } as unknown as express.Request;
        const res = {
            req,
            headersSent: false,
            setHeader: jest.fn(),
            status: jest.fn(),
            json: jest.fn()
        } as unknown as express.Response;
        (res.status as jest.Mock).mockReturnValue(res);

        await handleUpload(req, res, jest.fn());

        return { req, res };
    };

    beforeEach((): void => {
        jest.spyOn(usersDatabase, "getUserUploadQuota").mockResolvedValue(null);
        jest.spyOn(settingsDatabase, "getSettings").mockResolvedValue({
            id: "global",
            defaultUploadQuotaBytes: null,
            maxFileSizeBytes: storedLimitBytes
        });
    });

    afterEach((): void => {
        jest.restoreAllMocks();
    });

    it("should answer a Content-Length over the stored limit at once", async (): Promise<void> => {
        const { res } = await handleUploadOf(
            storedLimitBytes + UPLOAD_MULTIPART_OVERHEAD_BYTES + 1
        );

        expect(res.status).toHaveBeenCalledWith(413);
        expect(res.json).toHaveBeenCalledWith({
            error: Responses.UserUploads.uploadTooLarge(storedLimitBytes)
        });
    });

    it("should give the stored limit to the multipart parser", async (): Promise<void> => {
        const upload: jest.SpyInstance = jest.spyOn(multerHelpers, "upload").mockReturnValue({
            single: (): express.RequestHandler => jest.fn()
        } as unknown as multer.Multer);

        const { req } = await handleUploadOf(storedLimitBytes + UPLOAD_MULTIPART_OVERHEAD_BYTES);

        expect(upload).toHaveBeenCalledWith(storedLimitBytes);
        expect(req.maxFileSizeBytes).toBe(storedLimitBytes);
    });
});
