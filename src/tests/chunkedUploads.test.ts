import request from "supertest";
import supertest from "supertest";
import http from "http";
import fs from "fs";
import path from "path";
import * as tus from "tus-js-client";
import { TestData } from "../constants/testData";
import { Responses } from "../constants/responses";
import { CHUNKED_UPLOADS_PER_ACCOUNT, CHUNKED_UPLOAD_CHUNK_MAX_BYTES } from "../constants/limits";
import { newObjectId } from "../helpers/prisma";
import { seedKey } from "./helpers/apiKeys";
import { TestUser, createTestUser, updateStoredUser } from "./helpers/testUsers";

const testPng: Buffer = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64"
);

const pngOfSize = (size: number): Buffer =>
    Buffer.concat([testPng, Buffer.alloc(size - testPng.length, 7)]);

const chunkContentType: string = "application/offset+octet-stream";

const metadataOf = (values: Record<string, string>): string =>
    Object.entries(values)
        .map(([key, value]) => `${key} ${Buffer.from(value).toString("base64")}`)
        .join(",");

const userDirOf = (userId: string): string => path.join(process.env.UPLOAD_DISK_DIRECTORY, userId);

const listUserDir = (userId: string): string[] =>
    fs.existsSync(userDirOf(userId)) ? fs.readdirSync(userDirOf(userId)).sort() : [];

const storedFileOf = (userId: string, id: string, extension: string): Buffer =>
    fs.readFileSync(path.join(userDirOf(userId), `${id}${extension}`));

const filesOf = (userId: string, id: string): string[] =>
    listUserDir(userId).filter((fileName) => fileName.startsWith(id));

const rawPatch = (
    cookie: string,
    id: string,
    headers: Record<string, string | number>
): Promise<{ request: http.ClientRequest; response: Promise<http.IncomingMessage> }> =>
    new Promise((resolve) => {
        const { hostname, port } = new URL(TestData.apiURL);
        const patch: http.ClientRequest = http.request({
            hostname,
            port,
            path: `/upload/chunked/${id}`,
            method: "PATCH",
            headers: { Cookie: cookie, "Tus-Resumable": "1.0.0", ...headers }
        });
        const response: Promise<http.IncomingMessage> = new Promise((done, fail) => {
            patch.once("response", done);
            patch.once("error", fail);
        });
        response.catch((): void => undefined);
        patch.once("socket", () => resolve({ request: patch, response }));
    });

describe("Chunked Uploads API Tests", (): void => {
    let user: TestUser;
    let other: TestUser;

    const create = (
        cookie: string,
        length: number | string | undefined,
        metadata: string = metadataOf({ filename: "movie.png" }),
        extra: Record<string, string> = {}
    ): supertest.Test => {
        const post: supertest.Test = request(TestData.apiURL)
            .post("/upload/chunked")
            .set("Cookie", cookie)
            .set("Tus-Resumable", "1.0.0")
            .set("Upload-Metadata", metadata)
            .set(extra);

        return length === undefined ? post : post.set("Upload-Length", String(length));
    };

    const createdId = async (length: number, cookie: string = user.cookie): Promise<string> =>
        (await create(cookie, length).expect(201)).body.id;

    const head = (cookie: string, id: string): supertest.Test =>
        request(TestData.apiURL)
            .head(`/upload/chunked/${id}`)
            .set("Cookie", cookie)
            .set("Tus-Resumable", "1.0.0");

    const patch = (
        cookie: string,
        id: string,
        offset: number | string,
        body: Buffer
    ): supertest.Test =>
        request(TestData.apiURL)
            .patch(`/upload/chunked/${id}`)
            .set("Cookie", cookie)
            .set("Tus-Resumable", "1.0.0")
            .set("Upload-Offset", String(offset))
            .set("Content-Type", chunkContentType)
            .send(body);

    beforeAll(async (): Promise<void> => {
        other = await createTestUser("chunk");
    });

    beforeEach(async (): Promise<void> => {
        user = await createTestUser("chunk");
    });

    describe("POST /upload/chunked", (): void => {
        it("should reject the request when not authenticated", async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .post("/upload/chunked")
                .set("Tus-Resumable", "1.0.0")
                .expect(403);

            expect(response.body).toHaveProperty("error", Responses.notLoggedIn);
        });

        it("should reject an API key without the uploads:write scope", async (): Promise<void> => {
            const { token } = await seedKey(user.id, ["uploads:read"]);

            await request(TestData.apiURL)
                .post("/upload/chunked")
                .set("Authorization", `Bearer ${token}`)
                .set("Tus-Resumable", "1.0.0")
                .set("Upload-Length", "10")
                .set("Upload-Metadata", metadataOf({ filename: "a.png" }))
                .expect(403);
        });

        it("should accept an API key with the uploads:write scope", async (): Promise<void> => {
            const { token } = await seedKey(user.id, ["uploads:write"]);

            const response: supertest.Response = await request(TestData.apiURL)
                .post("/upload/chunked")
                .set("Authorization", `Bearer ${token}`)
                .set("Tus-Resumable", "1.0.0")
                .set("Upload-Length", "10")
                .set("Upload-Metadata", metadataOf({ filename: "a.png" }))
                .expect(201);

            await request(TestData.apiURL)
                .delete(`/upload/chunked/${response.body.id}`)
                .set("Authorization", `Bearer ${token}`)
                .set("Tus-Resumable", "1.0.0")
                .expect(204);
        });

        it("should answer 412 without the tus version", async (): Promise<void> => {
            const response: supertest.Response = await request(TestData.apiURL)
                .post("/upload/chunked")
                .set("Cookie", user.cookie)
                .set("Upload-Length", "10")
                .expect(412);

            expect(response.body).toEqual({ error: Responses.UserUploads.unsupportedTusVersion });
            expect(response.headers["tus-version"]).toBe("1.0.0");
        });

        it.each([
            ["no Upload-Length", undefined],
            ["a zero Upload-Length", "0"],
            ["a negative Upload-Length", "-5"],
            ["a fractional Upload-Length", "1.5"],
            ["an Upload-Length that isn't a number", "abc"],
            ["an unsafe Upload-Length", "99999999999999999"]
        ])("should reject %s", async (_name: string, length: string | undefined) => {
            const response: supertest.Response = await create(user.cookie, length).expect(400);

            expect(response.body).toEqual({ error: Responses.UserUploads.invalidUploadLength });
        });

        it.each([
            ["a pair without a value separator in base64", "filename ***"],
            [
                "a repeated key",
                `${metadataOf({ filename: "a.png" })},${metadataOf({ filename: "b.png" })}`
            ],
            ["too many parts in a pair", "filename YS5wbmc= extra"],
            ["a value that isn't UTF-8", "filename /w=="],
            ["an oversized header", `filename ${"QQ==".repeat(2000)}`]
        ])("should reject %s", async (_name: string, metadata: string) => {
            const response: supertest.Response = await create(user.cookie, 10, metadata).expect(
                400
            );

            expect(response.body).toEqual({ error: Responses.UserUploads.invalidUploadMetadata });
        });

        it.each([
            ["no filename", metadataOf({ visibility: "public" })],
            ["a file name with a slash", metadataOf({ filename: "a/b.png" })],
            ["an empty file name", metadataOf({ filename: "   " })]
        ])("should reject %s", async (_name: string, metadata: string) => {
            const response: supertest.Response = await create(user.cookie, 10, metadata).expect(
                400
            );

            expect(response.body).toEqual({ error: Responses.UserUploads.invalidFileName });
        });

        it("should reject an invalid visibility", async (): Promise<void> => {
            const response: supertest.Response = await create(
                user.cookie,
                10,
                metadataOf({ filename: "a.png", visibility: "secret" })
            ).expect(400);

            expect(response.body).toEqual({ error: Responses.UserUploads.invalidVisibility });
        });

        it("should reject a length over the user's file size limit", async (): Promise<void> => {
            const limited: TestUser = await createTestUser("chunk");
            await updateStoredUser(limited.id, (f) => [f.uploadMaxFileSizeBytes.set(1024)]);

            const response: supertest.Response = await create(limited.cookie, 1025).expect(413);

            expect(response.body).toEqual({
                error: Responses.UserUploads.uploadTooLarge(1024)
            });
            expect(listUserDir(limited.id)).toEqual([]);
        });

        it("should reject a length over the user's quota", async (): Promise<void> => {
            const poor: TestUser = await createTestUser("chunk");
            await updateStoredUser(poor.id, (f) => [f.uploadQuotaBytes.set(100)]);

            const response: supertest.Response = await create(poor.cookie, 101).expect(413);

            expect(response.body).toEqual({ error: Responses.UserUploads.quotaExceeded });
        });

        it("should limit the unfinished chunked uploads of an account", async (): Promise<void> => {
            const busy: TestUser = await createTestUser("chunk");

            for (let index = 0; index < CHUNKED_UPLOADS_PER_ACCOUNT; index++) {
                await create(busy.cookie, 10).expect(201);
            }

            const response: supertest.Response = await create(busy.cookie, 10).expect(409);

            expect(response.body).toEqual({ error: Responses.UserUploads.tooManyChunkedUploads });
        });

        it("should create the session and point to it", async (): Promise<void> => {
            const response: supertest.Response = await create(user.cookie, 10).expect(201);
            const { id } = response.body;

            expect(id).toMatch(/^[0-9a-f]{24}$/);
            expect(response.headers.location).toBe(`/upload/chunked/${id}`);
            expect(response.headers["upload-offset"]).toBe("0");
            expect(response.headers["tus-resumable"]).toBe("1.0.0");
            expect(filesOf(user.id, id)).toEqual([`${id}~chunked`, `${id}~chunked.json`]);

            await request(TestData.apiURL)
                .delete(`/upload/chunked/${id}`)
                .set("Cookie", user.cookie)
                .set("Tus-Resumable", "1.0.0")
                .expect(204);
        });
    });

    describe("HEAD /upload/chunked/:id", (): void => {
        it("should report the offset and length", async (): Promise<void> => {
            const id: string = await createdId(10);

            const response: supertest.Response = await head(user.cookie, id).expect(200);

            expect(response.headers["upload-offset"]).toBe("0");
            expect(response.headers["upload-length"]).toBe("10");
            expect(response.headers["cache-control"]).toBe("no-store");
        });

        it("should answer 412 without the tus version", async (): Promise<void> => {
            await request(TestData.apiURL)
                .head(`/upload/chunked/${newObjectId()}`)
                .set("Cookie", user.cookie)
                .expect(412);
        });

        it("should answer 404 for another user's session, an unknown and a malformed ID", async (): Promise<void> => {
            const id: string = await createdId(10);

            await head(other.cookie, id).expect(404);
            await head(user.cookie, newObjectId()).expect(404);
            await head(user.cookie, "abc").expect(404);
        });
    });

    describe("PATCH /upload/chunked/:id", (): void => {
        it("should store a file sent in several chunks", async (): Promise<void> => {
            const content: Buffer = pngOfSize(3000);
            const id: string = await createdId(content.length);

            const first: supertest.Response = await patch(
                user.cookie,
                id,
                0,
                content.subarray(0, 1000)
            ).expect(204);
            expect(first.headers["upload-offset"]).toBe("1000");
            expect(first.headers["tus-resumable"]).toBe("1.0.0");

            expect((await head(user.cookie, id).expect(200)).headers["upload-offset"]).toBe("1000");

            await patch(user.cookie, id, 1000, content.subarray(1000, 2000)).expect(204);

            const last: supertest.Response = await patch(
                user.cookie,
                id,
                2000,
                content.subarray(2000)
            ).expect(201);

            expect(last.headers["upload-offset"]).toBe("3000");
            expect(last.body.message).toBe(Responses.UserUploads.uploadSuccess);
            expect(last.body.upload).toMatchObject({
                id,
                originalFileName: "movie.png",
                extension: ".png",
                mimeType: "image/png",
                fileSize: 3000,
                visibility: "private"
            });
            expect(filesOf(user.id, id)).toEqual([`${id}.png`]);
            expect(storedFileOf(user.id, id, ".png").equals(content)).toBe(true);

            const details: supertest.Response = await request(TestData.apiURL)
                .get(`/upload/${id}`)
                .set("Cookie", user.cookie)
                .expect(200);
            expect(details.body.upload.id).toBe(id);

            const finished: supertest.Response = await head(user.cookie, id).expect(200);
            expect(finished.headers["upload-offset"]).toBe("3000");
            expect(finished.headers["upload-length"]).toBe("3000");
            await head(other.cookie, id).expect(404);
            await patch(user.cookie, id, 3000, Buffer.alloc(1)).expect(404);
        });

        it("should keep the visibility given in the metadata", async (): Promise<void> => {
            const content: Buffer = pngOfSize(200);
            const id: string = (
                await create(
                    user.cookie,
                    content.length,
                    metadataOf({ filename: "ünï.png", visibility: "public" })
                ).expect(201)
            ).body.id;

            const response: supertest.Response = await patch(user.cookie, id, 0, content).expect(
                201
            );

            expect(response.body.upload).toMatchObject({
                originalFileName: "ünï.png",
                visibility: "public"
            });
        });

        it("should resume after a dropped connection", async (): Promise<void> => {
            const content: Buffer = pngOfSize(400000);
            const id: string = await createdId(content.length);

            const { request: dropped } = await rawPatch(user.cookie, id, {
                "Upload-Offset": 0,
                "Content-Type": chunkContentType,
                "Content-Length": content.length
            });
            dropped.write(content.subarray(0, 150000));
            await new Promise((resolve) => setTimeout(resolve, 300));
            dropped.destroy();
            await new Promise((resolve) => setTimeout(resolve, 300));

            const offset: number = Number(
                (await head(user.cookie, id).expect(200)).headers["upload-offset"]
            );
            expect(offset).toBeGreaterThan(0);
            expect(offset).toBeLessThanOrEqual(150000);

            await patch(user.cookie, id, offset, content.subarray(offset)).expect(201);

            expect(storedFileOf(user.id, id, ".png").equals(content)).toBe(true);
        });

        it("should answer 423 while another request is writing to the session", async (): Promise<void> => {
            const content: Buffer = pngOfSize(2000);
            const id: string = await createdId(content.length);

            const { request: slow } = await rawPatch(user.cookie, id, {
                "Upload-Offset": 0,
                "Content-Type": chunkContentType,
                "Content-Length": content.length
            });
            slow.write(content.subarray(0, 500));
            await new Promise((resolve) => setTimeout(resolve, 300));

            const response: supertest.Response = await patch(user.cookie, id, 0, content).expect(
                423
            );
            expect(response.body).toEqual({ error: Responses.UserUploads.chunkedUploadBusy });

            slow.destroy();
        });

        it("should answer 409 for an offset that isn't the current one", async (): Promise<void> => {
            const id: string = await createdId(100);

            const response: supertest.Response = await patch(
                user.cookie,
                id,
                5,
                Buffer.alloc(10)
            ).expect(409);

            expect(response.body).toEqual({ error: Responses.UserUploads.uploadOffsetMismatch });
        });

        it("should answer 400 for a missing or malformed offset", async (): Promise<void> => {
            const id: string = await createdId(100);

            for (const offset of ["", "-1", "abc"]) {
                const response: supertest.Response = await patch(
                    user.cookie,
                    id,
                    offset,
                    Buffer.alloc(10)
                ).expect(400);

                expect(response.body).toEqual({ error: Responses.UserUploads.invalidUploadOffset });
            }
        });

        it("should answer 415 for another content type", async (): Promise<void> => {
            const id: string = await createdId(100);

            const response: supertest.Response = await patch(user.cookie, id, 0, Buffer.alloc(10))
                .set("Content-Type", "application/octet-stream")
                .expect(415);

            expect(response.body).toEqual({ error: Responses.UserUploads.invalidChunkContentType });
        });

        it("should answer 413 for a chunk going past the upload length", async (): Promise<void> => {
            const id: string = await createdId(100);

            const response: supertest.Response = await patch(
                user.cookie,
                id,
                0,
                Buffer.alloc(101)
            ).expect(413);

            expect(response.body).toEqual({ error: Responses.UserUploads.chunkBeyondUploadLength });
        });

        it("should answer 413 at once for a chunk over the chunk limit", async (): Promise<void> => {
            await updateStoredUser(user.id, (f) => [
                f.uploadMaxFileSizeBytes.set(CHUNKED_UPLOAD_CHUNK_MAX_BYTES * 4),
                f.uploadQuotaBytes.set(CHUNKED_UPLOAD_CHUNK_MAX_BYTES * 4)
            ]);
            const id: string = await createdId(CHUNKED_UPLOAD_CHUNK_MAX_BYTES * 2);
            const { request: chunk, response } = await rawPatch(user.cookie, id, {
                "Upload-Offset": 0,
                "Content-Type": chunkContentType,
                "Content-Length": CHUNKED_UPLOAD_CHUNK_MAX_BYTES + 1
            });
            chunk.flushHeaders();

            const answer: http.IncomingMessage = await response;
            const body: string = await new Promise((resolve) => {
                let text: string = "";
                answer.on("data", (part) => (text += part));
                answer.on("end", () => resolve(text));
            });

            expect(answer.statusCode).toBe(413);
            expect(JSON.parse(body)).toEqual({
                error: Responses.UserUploads.chunkTooLarge(CHUNKED_UPLOAD_CHUNK_MAX_BYTES)
            });
            chunk.destroy();
        });

        it("should answer 411 for a chunk without a Content-Length", async (): Promise<void> => {
            const id: string = await createdId(100);
            const { request: chunk, response } = await rawPatch(user.cookie, id, {
                "Upload-Offset": 0,
                "Content-Type": chunkContentType
            });
            chunk.write(Buffer.alloc(10));

            const answer: http.IncomingMessage = await response;

            expect(answer.statusCode).toBe(411);
            chunk.destroy();
        });

        it("should answer 404 for another user's session", async (): Promise<void> => {
            const id: string = await createdId(100);

            await patch(other.cookie, id, 0, Buffer.alloc(10)).expect(404);
            await patch(user.cookie, "abc", 0, Buffer.alloc(10)).expect(404);
            expect(filesOf(user.id, id)).toEqual([`${id}~chunked`, `${id}~chunked.json`]);
        });

        it("should reject an unsupported file type and remove its files", async (): Promise<void> => {
            const content: Buffer = Buffer.from([0x68, 0x69, 0xff, 0xfe, 0x00, 0x01]);
            const id: string = (
                await create(
                    user.cookie,
                    content.length,
                    metadataOf({ filename: "notes.txt" })
                ).expect(201)
            ).body.id;

            const response: supertest.Response = await patch(user.cookie, id, 0, content).expect(
                415
            );

            expect(response.body).toEqual({ error: Responses.UserUploads.unsupportedFileType });
            expect(filesOf(user.id, id)).toEqual([]);
        });

        it("should reject the file when the quota no longer fits it", async (): Promise<void> => {
            const squeezed: TestUser = await createTestUser("chunk");
            const content: Buffer = pngOfSize(500);
            const id: string = await createdId(content.length, squeezed.cookie);
            await updateStoredUser(squeezed.id, (f) => [f.uploadQuotaBytes.set(100)]);

            const response: supertest.Response = await patch(
                squeezed.cookie,
                id,
                0,
                content
            ).expect(413);

            expect(response.body).toEqual({ error: Responses.UserUploads.quotaExceeded });
            expect(filesOf(squeezed.id, id)).toEqual([]);
        });

        it("should drop a session whose file no longer fits the file size limit", async (): Promise<void> => {
            const shrunk: TestUser = await createTestUser("chunk");
            const id: string = await createdId(5000, shrunk.cookie);
            await updateStoredUser(shrunk.id, (f) => [f.uploadMaxFileSizeBytes.set(1000)]);

            const response: supertest.Response = await patch(
                shrunk.cookie,
                id,
                0,
                Buffer.alloc(100)
            ).expect(413);

            expect(response.body).toEqual({ error: Responses.UserUploads.uploadTooLarge(1000) });
            expect(filesOf(shrunk.id, id)).toEqual([]);
        });
    });

    describe("DELETE /upload/chunked/:id", (): void => {
        it("should remove the session and its files", async (): Promise<void> => {
            const id: string = await createdId(100);
            await patch(user.cookie, id, 0, Buffer.alloc(10)).expect(204);

            await request(TestData.apiURL)
                .delete(`/upload/chunked/${id}`)
                .set("Cookie", user.cookie)
                .set("Tus-Resumable", "1.0.0")
                .expect(204);

            expect(filesOf(user.id, id)).toEqual([]);
            await head(user.cookie, id).expect(404);
        });

        it("should answer 404 for another user's session", async (): Promise<void> => {
            const id: string = await createdId(100);

            const response: supertest.Response = await request(TestData.apiURL)
                .delete(`/upload/chunked/${id}`)
                .set("Cookie", other.cookie)
                .set("Tus-Resumable", "1.0.0")
                .expect(404);

            expect(response.body).toEqual({ error: Responses.UserUploads.chunkedUploadNotFound });
            expect(filesOf(user.id, id)).toHaveLength(2);
        });
    });

    describe("tus-js-client", (): void => {
        it("should upload a file in chunks", async (): Promise<void> => {
            const content: Buffer = pngOfSize(3 * 1024 * 1024 + 123);

            const uploadUrl: string = await new Promise((resolve, reject) => {
                const client: tus.Upload = new tus.Upload(content, {
                    endpoint: `${TestData.apiURL}/upload/chunked`,
                    chunkSize: 1024 * 1024,
                    retryDelays: null,
                    metadata: { filename: "big.png", visibility: "public" },
                    headers: { Cookie: user.cookie },
                    onError: reject,
                    onSuccess: () => resolve(client.url)
                });
                client.start();
            });

            const id: string = uploadUrl.split("/").pop();

            expect(storedFileOf(user.id, id, ".png").equals(content)).toBe(true);

            const details: supertest.Response = await request(TestData.apiURL)
                .get(`/upload/${id}`)
                .set("Cookie", user.cookie)
                .expect(200);
            expect(details.body.upload).toMatchObject({
                originalFileName: "big.png",
                fileSize: content.length,
                visibility: "public"
            });
        });
    });
});
