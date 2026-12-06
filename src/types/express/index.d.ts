import "express";
import { AllowedUploadType } from "../../constants/uploads";
import { OauthClient } from "../../helpers/oauthClients";

declare module "express" {
    interface Request {
        identity?: {
            _id: string;
            username: string;
            email: string;
            apiKeyId?: string;
            scopes?: string[];
        };
        uploadId?: string;
        maxFileSizeBytes?: number;
        uploadType?: AllowedUploadType;
        oauthClient?: OauthClient;
    }
}
