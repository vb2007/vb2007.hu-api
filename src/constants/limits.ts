export const SHORT_URL_MAX_LENGTH: number = 2000;
export const SHORT_URL_CODE_LENGTH: number = 6;
export const SHORT_URL_CODE_ATTEMPTS: number = 5;
export const SHORT_URLS_PER_USER_MAX: number = 10000;

export const USERNAME_MIN_LENGTH: number = 2;
export const USERNAME_MAX_LENGTH: number = 16;
export const PASSWORD_MIN_LENGTH: number = 8;
export const PASSWORD_MAX_LENGTH: number = 128;
export const EMAIL_MAX_LENGTH: number = 254;
export const EMAIL_LOCAL_PART_MAX_LENGTH: number = 64;

export const PASTE_MIN_LENGTH: number = 2;
export const PASTE_MAX_LENGTH: number = 10000;
export const PASTE_LANGUAGE_MIN_LENGTH: number = 1;
export const PASTE_LANGUAGE_MAX_LENGTH: number = 32;
export const PASTE_PREVIEW_LENGTH: number = 100;

export const SESSION_MAX_AGE_MS: number = 1000 * 60 * 60 * 24 * 7;
export const DEVICE_COOKIE_MAX_AGE_MS: number = 1000 * 60 * 60 * 24 * 30;

export const LIST_MAX_LIMIT: number = 50;
export const LIST_QUERY_MAX_LENGTH: number = 100;
export const OWNER_SEARCH_MAX_USERS: number = 100;

export const UPLOAD_FILE_NAME_MIN_LENGTH: number = 1;
export const UPLOAD_FILE_NAME_MAX_LENGTH: number = 255;
export const UPLOADS_PER_ACCOUNT: number = 10000;
export const UPLOAD_URL_TTL_SECONDS: number = 60 * 60;
export const UPLOAD_MULTIPART_OVERHEAD_BYTES: number = 64 * 1024;
export const UPLOAD_MAX_FIELDS: number = 1;
export const UPLOAD_MAX_FILES: number = 1;
export const UPLOAD_JSON_VALIDATION_MAX_BYTES: number = 1024 * 1024;
export const PARTIAL_UPLOAD_MIN_AGE_MS: number = 60 * 60 * 1000;
export const PARTIAL_UPLOAD_SWEEP_INTERVAL_MS: number = 60 * 60 * 1000;
export const CHUNKED_UPLOAD_CHUNK_MAX_BYTES: number = 64 * 1024 * 1024;
export const CHUNKED_UPLOADS_PER_ACCOUNT: number = 5;
export const CHUNKED_UPLOAD_METADATA_MAX_LENGTH: number = 4096;
export const CHUNKED_UPLOAD_MIN_AGE_MS: number = 24 * 60 * 60 * 1000;

export const JSON_BODY_MAX_BYTES: number = 100 * 1024;
export const PIPELINED_REQUESTS_MAX: number = 32;

export const FAILED_ATTEMPTS_WINDOW_MS: number = 15 * 60 * 1000;
export const FAILED_ATTEMPTS_PER_ACCOUNT: number = 10;
export const FAILED_ATTEMPTS_PER_IP: number = 100;
export const FAILED_LOGINS_PER_EMAIL: number = 100;
export const IP_SUBNET: number = 56;
export const EMAIL_AND_IP_SUBNET: number = 48;
export const MAIL_SENDS_WINDOW_MS: number = 60 * 60 * 1000;
export const MAIL_SENDS_PER_IP: number = 10;
export const USERNAME_CHECKS_WINDOW_MS: number = 60 * 1000;
export const USERNAME_CHECKS_PER_IP: number = 30;

export const REGISTRATION_CODE_MINUTES: number = 15;
export const PENDING_REGISTRATION_HOURS: number = 24;
export const EMAIL_CHANGE_CODE_MINUTES: number = 15;
export const PASSWORD_RESET_CODE_MINUTES: number = 30;
export const GITHUB_OAUTH_MINUTES: number = 10;
export const GITHUB_REAUTH_MINUTES: number = 10;
export const GITHUB_SIGN_UP_ATTEMPTS: number = 3;

export const EMAIL_CODE_LENGTH: number = 6;
export const EMAIL_CODE_MAX_ATTEMPTS: number = 5;
export const EMAIL_CODE_RESEND_SECONDS: number = 60;
export const CODE_FAILURES_WINDOW_MS: number = 24 * 60 * 60 * 1000;
export const CODE_FAILURES_PER_DAY: number = 20;
export const EMAIL_CHANGE_CODES_PER_DAY: number = 10;

export const MFA_CHALLENGE_MINUTES: number = 10;
export const MFA_CHALLENGE_ATTEMPTS: number = 5;
export const MFA_COOKIE_MAX_AGE_MS: number = 24 * 60 * 60 * 1000;
export const MFA_EMAILS_PER_DAY: number = 10;
export const MFA_TOTP_SETUP_MINUTES: number = 10;
export const MFA_TOTP_SETUP_ATTEMPTS: number = 5;
export const MFA_RECOVERY_CODES: number = 10;
export const SECURITY_NOTICES_PER_DAY: number = 10;

export const MAX_SAFE_MEGABYTES: number = Math.floor(Number.MAX_SAFE_INTEGER / (1024 * 1024));

export const PASSKEYS_PER_ACCOUNT: number = 10;
export const PASSKEY_NAME_MAX_LENGTH: number = 64;
export const PASSKEY_CHALLENGE_MINUTES: number = 5;
export const PASSKEY_OPTIONS_WINDOW_MS: number = 60 * 1000;
export const PASSKEY_OPTIONS_PER_IP: number = 30;

export const API_KEYS_MAX: number = 10;
export const API_KEY_NAME_MAX_LENGTH: number = 64;
export const API_KEY_EXPIRY_MIN_DAYS: number = 1;
export const API_KEY_EXPIRY_MAX_DAYS: number = 365;
export const API_KEY_EXPIRY_DEFAULT_DAYS: number = 90;
export const API_KEY_LAST_USE_INTERVAL_MS: number = 60 * 1000;
export const API_KEY_SCOPES: readonly string[] = [
    "account:read",
    "account:write",
    "pastes:read",
    "pastes:write",
    "shortUrls:read",
    "shortUrls:write",
    "uploads:read",
    "uploads:write",
    "admin:read",
    "admin:write"
];

export const OAUTH_CLIENT_CHECKS_PER_IP: number = 10;
export const ACCOUNT_STATUS_REQUESTS_WINDOW_MS: number = 60 * 1000;
export const ACCOUNT_STATUS_REQUESTS_PER_CLIENT: number = 120;
export const OAUTH_STATUS_ENTRIES_MAX: number = 200;
export const OAUTH_CODE_SECONDS: number = 60;
export const OAUTH_ACCESS_TOKEN_SECONDS: number = 5 * 60;
export const OAUTH_PARAM_MAX_LENGTH: number = 512;
export const OAUTH_AUTHORIZATIONS_WINDOW_MS: number = 60 * 1000;
export const OAUTH_AUTHORIZATIONS_PER_ACCOUNT: number = 30;
export const FAILED_TOKEN_EXCHANGES_PER_CLIENT: number = 200;
export const OAUTH_TOKEN_FORM_MAX_BYTES: number = 16 * 1024;
export const OAUTH_INACTIVE_INTROSPECTIONS_PER_CLIENT: number = 1000;
