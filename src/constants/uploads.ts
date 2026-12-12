export const UPLOAD_CATEGORIES = ["image", "video", "audio", "document", "archive"] as const;

export type UploadCategory = (typeof UPLOAD_CATEGORIES)[number];

export interface AllowedUploadType {
    mimeType: string;
    extension: string;
    category: UploadCategory;
}

export const ALLOWED_UPLOAD_TYPES: AllowedUploadType[] = [
    { mimeType: "image/png", extension: ".png", category: "image" },
    { mimeType: "image/jpeg", extension: ".jpg", category: "image" },
    { mimeType: "image/gif", extension: ".gif", category: "image" },
    { mimeType: "image/webp", extension: ".webp", category: "image" },
    { mimeType: "image/avif", extension: ".avif", category: "image" },
    { mimeType: "image/bmp", extension: ".bmp", category: "image" },
    { mimeType: "image/tiff", extension: ".tiff", category: "image" },
    { mimeType: "image/heic", extension: ".heic", category: "image" },
    { mimeType: "image/x-icon", extension: ".ico", category: "image" },
    { mimeType: "video/mp4", extension: ".mp4", category: "video" },
    { mimeType: "video/webm", extension: ".webm", category: "video" },
    { mimeType: "video/quicktime", extension: ".mov", category: "video" },
    { mimeType: "video/matroska", extension: ".mkv", category: "video" },
    { mimeType: "video/vnd.avi", extension: ".avi", category: "video" },
    { mimeType: "video/x-m4v", extension: ".m4v", category: "video" },
    { mimeType: "video/3gpp", extension: ".3gp", category: "video" },
    { mimeType: "audio/mpeg", extension: ".mp3", category: "audio" },
    { mimeType: "audio/ogg", extension: ".ogg", category: "audio" },
    { mimeType: "audio/wav", extension: ".wav", category: "audio" },
    { mimeType: "audio/flac", extension: ".flac", category: "audio" },
    { mimeType: "audio/mp4", extension: ".m4a", category: "audio" },
    { mimeType: "audio/aac", extension: ".aac", category: "audio" },
    { mimeType: "application/pdf", extension: ".pdf", category: "document" },
    { mimeType: "text/plain", extension: ".txt", category: "document" },
    { mimeType: "text/markdown", extension: ".md", category: "document" },
    { mimeType: "text/csv", extension: ".csv", category: "document" },
    { mimeType: "application/json", extension: ".json", category: "document" },
    {
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        extension: ".docx",
        category: "document"
    },
    {
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        extension: ".xlsx",
        category: "document"
    },
    {
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        extension: ".pptx",
        category: "document"
    },
    {
        mimeType: "application/vnd.oasis.opendocument.text",
        extension: ".odt",
        category: "document"
    },
    { mimeType: "application/epub+zip", extension: ".epub", category: "document" },
    { mimeType: "application/zip", extension: ".zip", category: "archive" },
    { mimeType: "application/x-7z-compressed", extension: ".7z", category: "archive" },
    { mimeType: "application/x-tar", extension: ".tar", category: "archive" },
    { mimeType: "application/gzip", extension: ".gz", category: "archive" },
    { mimeType: "application/x-rar-compressed", extension: ".rar", category: "archive" },
    { mimeType: "application/x-bzip2", extension: ".bz2", category: "archive" },
    { mimeType: "application/x-xz", extension: ".xz", category: "archive" },
    { mimeType: "application/zstd", extension: ".zst", category: "archive" }
];
