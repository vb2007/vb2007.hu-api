import {
    API_KEYS_MAX,
    API_KEY_EXPIRY_MAX_DAYS,
    API_KEY_EXPIRY_MIN_DAYS,
    API_KEY_NAME_MAX_LENGTH,
    API_KEY_SCOPES,
    CHUNKED_UPLOADS_PER_ACCOUNT,
    OAUTH_PARAM_MAX_LENGTH,
    OAUTH_STATUS_ENTRIES_MAX,
    PASSKEYS_PER_ACCOUNT,
    PASSKEY_NAME_MAX_LENGTH,
    PASSWORD_MAX_LENGTH,
    PASSWORD_MIN_LENGTH,
    PASTE_LANGUAGE_MAX_LENGTH,
    PASTE_LANGUAGE_MIN_LENGTH,
    PASTE_MAX_LENGTH,
    PASTE_MIN_LENGTH,
    SHORT_URL_MAX_LENGTH,
    SHORT_URLS_PER_USER_MAX,
    UPLOAD_FILE_NAME_MAX_LENGTH,
    UPLOAD_FILE_NAME_MIN_LENGTH,
    UPLOADS_PER_ACCOUNT,
    USERNAME_MAX_LENGTH,
    USERNAME_MIN_LENGTH
} from "./limits";

const MEGABYTE: number = 1024 * 1024;

const sizeLimit = (bytes: number): string =>
    bytes % MEGABYTE === 0 ? `${bytes / MEGABYTE} MB` : `${bytes} byte`;

export class Responses {
    static readonly notLoggedIn: string = "You must be logged in to perform this action.";
    static readonly notAuthorized: string = "You do not have permission to perform this action.";
    static readonly invalidJson: string =
        "The request body must be valid JSON: an object or an array.";
    static readonly requestTooLarge: string = "request entity too large";
    static readonly internalServerError: string =
        "Something went wrong on the server: please try again later.";
    static readonly tooManyFailedAttempts: string = "Too many failed attempts: try again later.";
    static readonly tooManyEmails: string = "Too many e-mails requested: try again later.";
    static readonly tooManyUsernameChecks: string =
        "Too many username checks requested: try again later.";
    static readonly tooManyPipelinedRequests: string =
        "Too many requests were sent without waiting for an answer: send them one at a time.";
    static readonly routeNotFound: string = "There is no such route: check the URL and method.";
    static readonly foreignOrigin: string =
        "Requests from this origin aren't allowed: send it from the site, or with an API key.";
    static invalidQuery(param: string): string {
        return `Invalid value for ${param}.`;
    }

    static readonly Sharex = class {
        static readonly invalidHost: string =
            "The Host header must be a plain host name with an optional port.";
    };

    static readonly Database = class {
        static readonly invalidIdFormat: string =
            "Invalid ID format: must be a 24 character HEX string.";
    };

    static readonly Authentication = class {
        //Login
        static readonly missingEmailPassword: string =
            "You must provide an E-mail address and a password.";
        static readonly invalidCredentials: string =
            "Incorrect e-mail address or password. If you signed up with GitHub, log in with GitHub.";
        static readonly incorrectPassword: string = "The provided password is incorrect.";
        static readonly accountSuspended: string =
            "This account is suspended: it can't log in until the superuser lifts the suspension.";
        static loginSuccess(username: string): string {
            return `Login successful with user ${username}.`;
        }

        //Logout
        static readonly logoutSuccess: string = "Logged out successfully.";

        //Register
        static readonly missingEmailPasswordUsername: string =
            "You must provide a username, E-mail address, and a password.";
        static readonly emailAlreadyExists: string =
            "An account with this E-mail address already exists.";
        static readonly invalidEmailFormat: string =
            "The e-mail address is invalid: must match name@provider.com format.";
        static readonly disposableEmail: string =
            "Disposable (temporary) e-mail addresses can't be used: use a permanent one.";
        static readonly undeliverableEmailDomain: string =
            "This e-mail address's domain can't receive e-mail: check it for typos.";
        static readonly usernameTaken: string = "This username is already taken.";
        static readonly usernameTooShort: string = `The username's too short: it must be between ${USERNAME_MIN_LENGTH} and ${USERNAME_MAX_LENGTH} characters.`;
        static readonly usernameTooLong: string = `The username's too long: it must be between ${USERNAME_MIN_LENGTH} and ${USERNAME_MAX_LENGTH} characters.`;
        static readonly usernameInvalidCharacters: string =
            "The username has invalid characters: it can't contain invisible or control characters, or whitespace other than spaces. If you pasted it, type it again by hand: a pasted space can be a no-break space.";
        static readonly passwordTooShort: string = `The password's too short: it must be between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters.`;
        static readonly passwordTooLong: string = `The password's too long: it must be between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters.`;
        static registrationSuccess(username: string): string {
            return `User ${username} registered successfully.`;
        }
        static registrationCodeSent(email: string): string {
            return `A confirmation code was sent to ${email}: send it to POST /auth/register/verify to finish registering.`;
        }
        static readonly registrationCodeResent: string =
            "If a registration is waiting for this address, a confirmation code was sent to it in the last minute or just now: use the latest one.";
        static readonly missingEmail: string = "You must provide an E-mail address.";
        static readonly missingEmailCodeUsernamePassword: string =
            "You must provide an E-mail address, the confirmation code, a username and a password.";

        //Password reset
        static readonly passwordResetSent: string =
            "If an account uses this address, a password reset code was sent to it in the last minute or just now: use the latest one.";
        static readonly missingPasswordResetFields: string =
            "You must provide the E-mail address, the code and a new password.";
        static readonly passwordResetSuccess: string =
            "Password reset successfully: log in with the new password.";
        static readonly missingPasswordResetLinkFields: string =
            "You must provide the reset link's token and a new password.";
        static readonly invalidPasswordResetLink: string =
            "The reset link is wrong, expired or already used: request a new one.";
    };

    static readonly EmailCodes = class {
        static readonly invalidCode: string =
            "The code is wrong, expired or already used: check it or request a new one.";
        static readonly mailFailed: string = "The e-mail couldn't be sent: please try again later.";
        static readonly mailBudgetUsedUp: string =
            "No more registration e-mails can be sent today: please try again after the daily limit resets.";
        static readonly mailBudgetUsedUpForAccounts: string =
            "No more e-mails can be sent today: please try again after the daily limit resets.";
        static resendTooSoon(seconds: number): string {
            return `A code was sent just now: wait ${seconds} seconds before requesting another one.`;
        }
    };

    static readonly GithubOauth = class {
        //Error codes of the /login or /account ?oauthError= redirect
        static readonly notConfigured: string = "notConfigured";
        static readonly accessDenied: string = "accessDenied";
        static readonly invalidState: string = "invalidState";
        static readonly githubError: string = "githubError";
        static readonly noVerifiedEmail: string = "noVerifiedEmail";
        static readonly emailExists: string = "emailExists";
        static readonly githubAlreadyLinked: string = "githubAlreadyLinked";
        static readonly githubOtherLinked: string = "githubOtherLinked";
        static readonly notLoggedIn: string = "notLoggedIn";
        static readonly accountSuspended: string = "accountSuspended";
        static readonly apiKeyNotAccepted: string = "apiKeyNotAccepted";

        //Link & Unlink
        static readonly missingPassword: string =
            "You must provide your password to link or unlink GitHub.";

        //Unlink
        static readonly githubNotLinked: string = "No GitHub account is linked to this account.";
        static readonly cannotUnlinkWithoutPassword: string =
            "This account has no password: set one before unlinking GitHub, since it's the only way to log in.";
        static readonly githubUnlinkedSuccess: string = "GitHub account unlinked successfully.";
    };

    static readonly Users = class {
        static readonly missingUsername: string = "You must provide a username.";
        static readonly userUpdatedSuccess: string = "Username updated successfully.";
        static readonly userDeletedSuccess: string = "User deleted successfully.";
        static readonly missingPassword: string = "You must provide a password.";
        static readonly passwordAlreadySet: string = "This account already has a password.";
        static readonly passwordSetSuccess: string = "Password set successfully.";
        static githubReauthRequired(minutes: number): string {
            return `Confirm it's you first: log in with GitHub again (or relink it), then set the password within ${minutes} minutes.`;
        }

        //Change password
        static readonly missingPasswords: string =
            "You must provide the current password and a new password.";
        static readonly invalidRevokeApiKeys: string = "revokeApiKeys must be true or false.";
        static readonly noPasswordToChange: string =
            "This account has no password: set one first with POST /user/password.";
        static readonly passwordChangedSuccess: string = "Password changed successfully.";

        //Change e-mail
        static readonly noPasswordToChangeEmail: string =
            "This account has no password: set one before changing the e-mail address.";
        static readonly superuserEmailChange: string =
            "The superuser's e-mail address can't be changed here: change SUPERUSER_EMAIL in .env instead.";
        static readonly emailReservedForSuperuser: string =
            "This e-mail address is reserved for the superuser.";
        static readonly emailUpdatedSuccess: string = "E-mail address updated successfully.";
        static emailChangeCodeSent(email: string): string {
            return `A confirmation code was sent to ${email}: send it to POST /user/email/confirm to switch to that address.`;
        }
        static readonly emailChangeLimit: string =
            "Too many confirmation codes were mailed for this account today: try again later.";
        static readonly missingCode: string = "You must provide the confirmation code.";

        //Delete account
        static readonly missingDeletePassword: string =
            "You must provide your password to delete this account.";
        static readonly missingDeleteUsername: string =
            "This account has no password: provide your username to delete it.";
        static readonly incorrectDeleteUsername: string =
            "The provided username doesn't match this account.";
        static githubReauthRequiredToDelete(minutes: number): string {
            return `Confirm it's you first: log in with GitHub again (or relink it), then delete the account within ${minutes} minutes.`;
        }
    };

    static readonly ShortenUrl = class {
        //Shorten
        static readonly invalidUrl: string = "The URI/URL you've provided isn't valid.";
        static readonly urlTooLong: string = `The URI/URL can be at most ${SHORT_URL_MAX_LENGTH} characters long.`;
        static readonly alreadyShortened: string = "You've already shortened this URL.";
        static readonly tooManyShortUrls: string = `An account can have at most ${SHORT_URLS_PER_USER_MAX} short URLs: delete one first.`;
        static readonly urlShortenedSuccess: string = "URL shortened successfully";

        //Redirect & Delete
        static readonly urlNotFound: string = "The shortened URL cannot be found.";
        static readonly notAuthorizedToDelete: string =
            "You can only delete URLs created with your account.";
        static readonly urlDeletedSuccess: string = "Shortened URL deleted successfully.";
    };

    static readonly Pastebin = class {
        static readonly pasteNotFound: string = "There is no such paste with that ID.";

        //Create
        static readonly pasteCreatedSuccess: string = "Paste created successfully.";
        static readonly missingPaste: string = "You must provide the paste's content.";
        static readonly invalidPasteLength: string = `The paste's content must be between ${PASTE_MIN_LENGTH} and ${PASTE_MAX_LENGTH} characters.`;
        static readonly invalidLanguage: string = `The language is invalid: it must be ${PASTE_LANGUAGE_MIN_LENGTH}-${PASTE_LANGUAGE_MAX_LENGTH} lowercase letters, digits or +#- characters.`;

        //Update
        static readonly pasteUpdatedSuccess: string = "Paste updated successfully.";

        //Delete
        static readonly pasteDeletedSuccess: string = "Paste deleted successfully.";

        //Find by username
        static readonly noSuchUser: string = "There is no such user with that username.";
    };

    static readonly UserUploads = class {
        static readonly uploadNotFound: string = "There is no such upload.";
        static readonly uploadSuccess: string = "File uploaded successfully.";
        static readonly uploadDeletedSuccess: string = "Upload deleted successfully.";
        static readonly uploadUpdatedSuccess: string = "Upload updated successfully.";
        static readonly nothingToUpdate: string =
            "Nothing to update: send originalFileName or visibility.";
        static readonly invalidFileName: string = `File names must be ${UPLOAD_FILE_NAME_MIN_LENGTH}–${UPLOAD_FILE_NAME_MAX_LENGTH} characters, without slashes or control characters.`;
        static readonly noFileProvided: string = "No file was provided.";
        static readonly invalidVisibility: string = "Visibility must be public or private.";
        static readonly unsupportedFileType: string = "This file type isn't supported.";
        static readonly quotaExceeded: string = "This upload would go over your storage quota.";
        static readonly tooManyUploads: string = `An account can have at most ${UPLOADS_PER_ACCOUNT} uploads: delete one first.`;
        static readonly chunkedUploadNotFound: string = "There is no such chunked upload.";
        static readonly unsupportedTusVersion: string = "Tus-Resumable must be 1.0.0.";
        static readonly invalidUploadLength: string =
            "Upload-Length must be a whole number of bytes from 1.";
        static readonly invalidUploadMetadata: string =
            "Upload-Metadata must be comma-separated pairs of a key and a base64 value, like filename <base64>.";
        static readonly tooManyChunkedUploads: string = `An account can have at most ${CHUNKED_UPLOADS_PER_ACCOUNT} unfinished chunked uploads: finish or delete one first.`;
        static readonly invalidChunkContentType: string =
            "Chunks must be sent as application/offset+octet-stream.";
        static readonly invalidUploadOffset: string =
            "Upload-Offset must be a whole number of bytes from 0.";
        static readonly uploadOffsetMismatch: string =
            "Upload-Offset doesn't match the bytes received so far: send a HEAD request for the current offset.";
        static readonly chunkLengthRequired: string = "A chunk needs a Content-Length.";
        static readonly chunkBeyondUploadLength: string =
            "The chunk goes past the Upload-Length of the chunked upload.";
        static readonly chunkedUploadBusy: string =
            "Another request is already writing to this chunked upload.";
        static chunkTooLarge(maxBytes: number): string {
            return `A chunk can be at most ${sizeLimit(maxBytes)}.`;
        }
        static fileTooLarge(maxBytes: number): string {
            return `The file is larger than the ${sizeLimit(maxBytes)} limit.`;
        }
        static uploadTooLarge(maxBytes: number): string {
            return `The upload is larger than the ${sizeLimit(maxBytes)} file size limit allows.`;
        }
    };

    static readonly Admin = class {
        static readonly userNotFound: string = "There is no such user with that ID.";
        static readonly invalidQuota: string =
            "quotaBytes must be a whole number of bytes from 0, or null for the default quota.";
        static readonly quotaUpdatedSuccess: string = "Upload quota updated successfully.";
        static readonly invalidMaxFileSize: string =
            "maxFileSizeBytes must be a whole number of bytes from 1, or null for the default limit.";
        static readonly maxFileSizeUpdatedSuccess: string =
            "Upload file size limit updated successfully.";
        static readonly invalidDefaultQuota: string =
            "defaultUploadQuotaBytes must be a whole number of bytes from 0, or null to go back to UPLOAD_USER_QUOTA_MB.";
        static readonly invalidDefaultMaxFileSize: string =
            "maxFileSizeBytes must be a whole number of bytes from 1, or null to go back to UPLOAD_MAX_FILESIZE.";
        static readonly noSettingsToUpdate: string =
            "Nothing to update: send defaultUploadQuotaBytes or maxFileSizeBytes.";
        static readonly settingsUpdatedSuccess: string = "Settings updated successfully.";
        static readonly invalidSuspension: string = "suspended must be true or false.";
        static readonly superuserSuspension: string = "The superuser's account can't be suspended.";
        static readonly userSuspendedSuccess: string =
            "User suspended successfully: their session was ended.";
        static readonly userUnsuspendedSuccess: string = "User unsuspended successfully.";
        static readonly userRenamedSuccess: string = "Username updated successfully.";
        static readonly userLoggedOutSuccess: string = "User logged out successfully.";
        static readonly superuserLogout: string =
            "An API key can't log out the superuser's own account: use the session instead.";
        static readonly userApiKeysRevokedSuccess: string = "User's API keys revoked successfully.";
        static readonly rateLimitTargetMissing: string =
            "Send an email, an ip, a clientId or several of them to clear their rate limits.";
        static readonly invalidRateLimitEmail: string = "email must be a non-empty string.";
        static readonly invalidRateLimitIp: string = "ip must be a valid IPv4 or IPv6 address.";
        static readonly invalidRateLimitClientId: string =
            "clientId must be the id of a registered OAuth client.";
        static readonly rateLimitsCleared: string = "Rate limits cleared.";
        static readonly pendingRegistrationNotFound: string =
            "There is no such pending registration with that ID.";
        static readonly pendingRegistrationRemovedSuccess: string =
            "Pending registration removed successfully.";
        static readonly cannotDeleteSuperuser: string =
            "The superuser's own account can't be deleted.";
        static readonly userDeletedSuccess: string = "User deleted successfully.";
        static readonly superuserMfaReset: string =
            "The superuser's own MFA can't be reset here: turn its methods off from the account.";
        static readonly userMfaResetSuccess: string =
            "User's MFA reset successfully: every method is off and their session was ended.";
    };

    static readonly Passkeys = class {
        static readonly missingName: string = "You must provide a name for the passkey.";
        static readonly nameTooLong: string = `The passkey name can be at most ${PASSKEY_NAME_MAX_LENGTH} characters long.`;
        static readonly nameInvalidCharacters: string =
            "The passkey name can't contain line breaks or invisible formatting characters.";
        static readonly tooManyPasskeys: string = `An account can have at most ${PASSKEYS_PER_ACCOUNT} passkeys: delete one first.`;
        static readonly missingResponse: string =
            "You must provide the passkey's response from navigator.credentials.";
        static readonly challengeExpired: string =
            "The passkey request expired or was already used: start again.";
        static readonly invalidRegistration: string =
            "The passkey couldn't be verified: start again.";
        static readonly alreadyRegistered: string = "This passkey is already registered.";
        static readonly passkeyNotFound: string = "There is no such passkey on this account.";
        static readonly passkeyAddedSuccess: string = "Passkey added successfully.";
        static readonly passkeyRenamedSuccess: string = "Passkey renamed successfully.";
        static readonly passkeyDeletedSuccess: string = "Passkey deleted successfully.";
        static readonly invalidPasskey: string =
            "The passkey couldn't be verified: try again or log in another way.";
        static readonly tooManyRequests: string = "Too many passkey requests: try again later.";
    };

    static readonly ApiKeys = class {
        static readonly missingName: string = "You must provide a name for the API key.";
        static readonly nameTooLong: string = `The API key name can be at most ${API_KEY_NAME_MAX_LENGTH} characters long.`;
        static readonly nameInvalidCharacters: string =
            "The API key name can't contain line breaks or invisible formatting characters.";
        static readonly invalidScopes: string = `scopes must be a non-empty list of distinct scopes out of: ${API_KEY_SCOPES.join(", ")}, or a registered app's <client>:<scope>.`;
        static readonly adminScopesNotAllowed: string =
            "Only the superuser can give an API key admin scopes.";
        static readonly invalidExpiry: string = `expiresInDays must be a whole number of days from ${API_KEY_EXPIRY_MIN_DAYS} to ${API_KEY_EXPIRY_MAX_DAYS}, or null for a key that never expires.`;
        static readonly tooManyApiKeys: string = `An account can have at most ${API_KEYS_MAX} API keys: delete one first.`;
        static readonly apiKeyNotFound: string = "There is no such API key on this account.";
        static readonly apiKeyChanged: string =
            "The API key was changed by another request at the same time: list the keys and try again.";
        static readonly tooManySecurityNotices: string =
            "Too many security notices were mailed to this account today, and API keys can't be created or rotated without one: try again tomorrow.";
        static readonly missingPassword: string =
            "You must provide your password to create or rotate an API key.";
        static githubReauthRequired(minutes: number): string {
            return `Confirm it's you first: log in with GitHub again (or relink it), then create or rotate the API key within ${minutes} minutes.`;
        }
        static readonly apiKeyCreatedSuccess: string =
            "API key created: store the token somewhere safe, it isn't shown again.";
        static readonly apiKeyRotatedSuccess: string =
            "API key rotated, and the old token no longer works: store the new one somewhere safe, it isn't shown again.";
        static readonly apiKeyDeletedSuccess: string = "API key deleted successfully.";
        static readonly invalidApiKey: string =
            "The API key is malformed, unknown, expired or revoked: send it as Authorization: Bearer vbk_….";
        static readonly apiKeyNotAccepted: string =
            "This action needs a logged-in session: API keys aren't accepted here.";
        static apiKeyScopeMissing(scope: string): string {
            return `This API key doesn't have the ${scope} scope needed here.`;
        }
    };

    static readonly Mfa = class {
        //Login
        static readonly challengeExpired: string =
            "The login's second step expired, used up its tries or was never started: log in again.";
        static readonly missingMethod: string = "You must provide the MFA method.";
        static readonly missingProof: string =
            "You must provide what this MFA method checks, such as its code.";
        static readonly methodNotOn: string = "This MFA method isn't turned on for this account.";
        static readonly missingLinkToken: string = "You must provide the login link's token.";
        static readonly invalidLink: string =
            "The login link is wrong, expired or already used, or was opened in another browser: request a new one or log in again.";
        static readonly tooManyEmails: string =
            "Too many login codes were mailed to this account today: try again later, or use another MFA method.";
        static readonly emailCodeSent: string =
            "A code and a login link were sent to the account's e-mail address: send the code to POST /auth/mfa/verify, or open the link in this browser.";

        //Management
        static readonly missingPassword: string =
            "You must provide your password to change MFA settings.";
        static githubReauthRequired(minutes: number): string {
            return `Confirm it's you first: log in with GitHub again (or relink it), then change MFA settings within ${minutes} minutes.`;
        }
        static readonly emailNotVerified: string =
            "Confirm the account's e-mail address first (a password reset or an e-mail change confirms it), then turn on e-mail MFA.";
        static readonly emailMfaOn: string =
            "E-mail MFA turned on: logins now also need a code or link mailed to the account's address.";
        static readonly emailMfaOff: string = "E-mail MFA turned off.";
        static readonly totpMfaOn: string =
            "TOTP MFA turned on: logins now also need a code from the authenticator app.";
        static readonly totpMfaOff: string = "TOTP MFA turned off.";
        static readonly noMfaMethodOn: string =
            "Turn on an MFA method first: recovery codes only work alongside one.";
        static readonly recoveryCodesReplaced: string =
            "New recovery codes made, and the earlier ones no longer work: store these somewhere safe, they aren't shown again.";
    };

    static readonly OAuthClients = class {
        static unknownField(field: string, fields: string[]): string {
            return `Unknown field ${field}: send only ${fields.join(", ")}.`;
        }
        static readonly invalidId: string =
            "id must be 1-64 lowercase letters, digits or hyphens, starting with a letter or digit.";
        static reservedId(id: string): string {
            return `id ${id} is taken by the API key scopes.`;
        }
        static readonly invalidName: string = "name must be a non-empty string.";
        static readonly invalidSecretHash: string =
            "secretHash must be the client secret's SHA-256 as 64 lowercase hex digits.";
        static readonly invalidRedirectUris: string =
            "redirectUris must be a list of https URLs, or http ones on localhost, 127.0.0.1 or [::1], without a fragment.";
        static readonly invalidScopes: string =
            "scopes must be a list of distinct names of 1-64 lowercase letters, digits or hyphens each, starting with a letter or digit.";
        static readonly invalidAccountStatus: string = "accountStatus must be true or false.";
        static readonly noChanges: string =
            "Nothing to update: send name, redirectUris, scopes or accountStatus.";
        static readonly idTaken: string = "An OAuth client with this id already exists.";
        static readonly envClient: string =
            "This client comes from OAUTH_CLIENTS and can't be changed here: edit the variable and restart the API.";
        static readonly deletedSuccess: string = "OAuth client deleted successfully.";
    };

    static readonly OAuth = class {
        static readonly invalidClient: string =
            "The client credentials are missing or wrong: send them as Authorization: Basic base64(client_id:client_secret).";
        static readonly tooManyRequests: string =
            "Too many requests from this client: try again later.";
        static readonly accountStatusNotAllowed: string =
            "This client isn't allowed to check account status.";
        static readonly invalidStatusRequest: string = `Send emails and/or subs as lists of strings, 1-${OAUTH_STATUS_ENTRIES_MAX} entries in all.`;
        static readonly clientNotFound: string = "There is no such OAuth client.";
        static readonly unknownClient: string = "client_id isn't a registered OAuth client.";
        static readonly redirectUriNotAllowed: string =
            "redirect_uri isn't one of this client's redirect URIs.";
        static readonly invalidAuthorizeRequest: string = `Send response_type=code, code_challenge_method=S256, a code_challenge of 43 base64url characters, state and nonce of 1-${OAUTH_PARAM_MAX_LENGTH} characters each, and approve as true or false.`;
        static readonly tooManyAuthorizations: string =
            "Too many authorization requests from this account: try again later.";
        static readonly invalidTokenRequest: string =
            "Send grant_type=authorization_code with code, redirect_uri and code_verifier.";
        static readonly invalidCodeVerifier: string =
            "code_verifier must be 43-128 characters from A-Z, a-z, 0-9, -, ., _ and ~.";
        static readonly unsupportedGrantType: string =
            "Only grant_type=authorization_code is supported.";
        static readonly invalidCode: string =
            "The code is unknown, expired, already used or wasn't issued to this client.";
        static readonly codeMismatch: string =
            "The redirect_uri or code_verifier doesn't match the code's.";
        static readonly accountUnavailable: string = "The code's account was deleted or suspended.";
        static readonly missingToken: string = "Send the API key to check as token, a string.";
        static readonly tooManyInactiveTokens: string =
            "Too many inactive tokens were checked by this client: try again later.";
        static readonly missingAccessToken: string =
            "Send the access token from POST /oauth/token as Authorization: Bearer <access_token>.";
        static readonly invalidAccessToken: string =
            "The access token is malformed, unknown or expired, or its account was deleted or suspended.";
    };
}
