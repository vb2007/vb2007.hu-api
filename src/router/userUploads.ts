import express from "express";

import {
    checkUploadAccess,
    getUploadDetails,
    getUploadUsage,
    uploadFile,
    updateUpload,
    deleteUpload,
    listUploads
} from "../controllers/userUploads";
import {
    appendChunk,
    createChunkedUpload,
    deleteChunkedUpload,
    getChunkedUpload,
    requireTusVersion
} from "../controllers/chunkedUploads";
import {
    isAuthenticatedWith,
    isUploadOwner,
    handleUpload,
    verifyUploadType,
    checkUploadQuota
} from "../middlewares";

export default (router: express.Router): void => {
    router.get("/uploads/access", checkUploadAccess);
    router.get("/uploads/usage", isAuthenticatedWith("uploads:read"), getUploadUsage);
    router.get("/uploads", isAuthenticatedWith("uploads:read"), listUploads);
    router.get("/upload/:id", isAuthenticatedWith("uploads:read"), isUploadOwner, getUploadDetails);
    router.post(
        "/upload",
        isAuthenticatedWith("uploads:write"),
        handleUpload,
        checkUploadQuota,
        verifyUploadType,
        uploadFile
    );
    router.post(
        "/upload/chunked",
        isAuthenticatedWith("uploads:write"),
        requireTusVersion,
        createChunkedUpload
    );
    router.head(
        "/upload/chunked/:id",
        isAuthenticatedWith("uploads:write"),
        requireTusVersion,
        getChunkedUpload
    );
    router.patch(
        "/upload/chunked/:id",
        isAuthenticatedWith("uploads:write"),
        requireTusVersion,
        appendChunk,
        checkUploadQuota,
        verifyUploadType,
        uploadFile
    );
    router.delete(
        "/upload/chunked/:id",
        isAuthenticatedWith("uploads:write"),
        requireTusVersion,
        deleteChunkedUpload
    );
    router.patch("/upload/:id", isAuthenticatedWith("uploads:write"), isUploadOwner, updateUpload);
    router.delete("/upload/:id", isAuthenticatedWith("uploads:write"), isUploadOwner, deleteUpload);
};
