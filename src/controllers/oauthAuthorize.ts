import express from "express";
import { get, isPlainObject, pick } from "lodash";

import { User, getUserById } from "../database/users";
import { claimOauthCode, saveOauthCode } from "../database/oauthCodes";
import { findOauthAccessToken, saveOauthAccessToken } from "../database/oauthAccessTokens";
import { Responses } from "../constants/responses";
import { OAUTH_ACCESS_TOKEN_SECONDS, OAUTH_CODE_SECONDS } from "../constants/limits";
import { hasOneAuthorization, hashSessionToken, isSuperuserEmail } from "../helpers";
import { createOauthSecret } from "../helpers/github";
import { clientScopes, findClient } from "../helpers/oauthClients";
import { limitAccessTokenFailures, limitTokenExchangeFailures } from "../middlewares/rateLimit";
import {
    accessTokenOf,
    authorizeParams,
    authorizeRequestError,
    authorizeTargetOf,
    isCodeVerifier,
    isParam,
    verifierMatches,
    withQuery
} from "../helpers/oauthAuthorize";

const authorizePage: string = `${process.env.BASE_SITE_URL || "https://vb2007.hu"}/authorize`;

const bodyOf = (req: express.Request): Record<string, unknown> =>
    isPlainObject(req.body) ? req.body : {};

export const getOauthClient = (req: express.Request, res: express.Response) => {
    const client = findClient(req.params.clientId);

    if (!client) {
        return res.status(404).json({ error: Responses.OAuth.clientNotFound });
    }

    return res.status(200).json({ id: client.id, name: client.name, scopes: clientScopes(client) });
};

export const startAuthorization = (req: express.Request, res: express.Response) => {
    const target = authorizeTargetOf(req.query);

    if ("error" in target) {
        return res.redirect(302, withQuery(authorizePage, { error: target.error }));
    }

    const error = authorizeRequestError(req.query);

    if (error) {
        const { state } = req.query;

        return res.redirect(
            302,
            withQuery(target.redirectUri, { error, ...(isParam(state) && { state }) })
        );
    }

    return res.redirect(
        302,
        withQuery(authorizePage, pick(req.query, authorizeParams) as Record<string, string>)
    );
};

export const authorize = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const body: Record<string, unknown> = bodyOf(req);
        const target = authorizeTargetOf(body);

        if ("error" in target) {
            return res.status(400).json({
                error:
                    target.error === "invalid_client"
                        ? Responses.OAuth.unknownClient
                        : Responses.OAuth.redirectUriNotAllowed
            });
        }

        if (authorizeRequestError(body) || typeof body.approve !== "boolean") {
            return res.status(400).json({ error: Responses.OAuth.invalidAuthorizeRequest });
        }

        const state: string = body.state as string;

        if (!body.approve) {
            return res.status(200).json({
                redirectTo: withQuery(target.redirectUri, { error: "access_denied", state })
            });
        }

        const code: string = createOauthSecret();

        await saveOauthCode(hashSessionToken(code), {
            clientId: target.client.id,
            redirectUri: target.redirectUri,
            codeChallenge: body.code_challenge as string,
            nonce: body.nonce as string,
            userId: get(req, "identity._id"),
            expiresAt: new Date(Date.now() + OAUTH_CODE_SECONDS * 1000)
        });

        return res.status(200).json({ redirectTo: withQuery(target.redirectUri, { code, state }) });
    } catch (error) {
        return next(error);
    }
};

const identityOf = (user: User) => ({
    sub: user._id,
    email: user.email,
    email_verified: Boolean(user.authentication?.emailVerifiedAt),
    username: user.username,
    isSuperuser: isSuperuserEmail(user.email)
});

const answerTokenError = (
    req: express.Request,
    res: express.Response,
    error: string,
    description: string
) =>
    limitTokenExchangeFailures(req, res, (): void => {
        res.status(400).json({ error, error_description: description });
    });

export const exchangeCode = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const { grant_type, code, redirect_uri, code_verifier } = bodyOf(req);
        const stored =
            typeof code === "string" ? await claimOauthCode(hashSessionToken(code)) : null;

        if (typeof grant_type === "string" && grant_type !== "authorization_code") {
            return await answerTokenError(
                req,
                res,
                "unsupported_grant_type",
                Responses.OAuth.unsupportedGrantType
            );
        }

        if (
            grant_type !== "authorization_code" ||
            typeof code !== "string" ||
            typeof redirect_uri !== "string" ||
            typeof code_verifier !== "string"
        ) {
            return await answerTokenError(
                req,
                res,
                "invalid_request",
                Responses.OAuth.invalidTokenRequest
            );
        }

        if (!isCodeVerifier(code_verifier)) {
            return await answerTokenError(
                req,
                res,
                "invalid_request",
                Responses.OAuth.invalidCodeVerifier
            );
        }

        if (!stored || stored.clientId !== req.oauthClient.id) {
            return await answerTokenError(req, res, "invalid_grant", Responses.OAuth.invalidCode);
        }

        if (
            stored.redirectUri !== redirect_uri ||
            !verifierMatches(stored.codeChallenge, code_verifier)
        ) {
            return await answerTokenError(req, res, "invalid_grant", Responses.OAuth.codeMismatch);
        }

        const user = await getUserById(String(stored.userId));

        if (!user || user.suspendedAt) {
            return await answerTokenError(
                req,
                res,
                "invalid_grant",
                Responses.OAuth.accountUnavailable
            );
        }

        const accessToken: string = createOauthSecret();

        await saveOauthAccessToken(hashSessionToken(accessToken), {
            clientId: req.oauthClient.id,
            userId: user._id,
            expiresAt: new Date(Date.now() + OAUTH_ACCESS_TOKEN_SECONDS * 1000)
        });

        return res.status(200).json({
            ...identityOf(user),
            nonce: stored.nonce,
            access_token: accessToken,
            token_type: "Bearer",
            expires_in: OAUTH_ACCESS_TOKEN_SECONDS
        });
    } catch (error) {
        return next(error);
    }
};

const answerInvalidAccessToken = (req: express.Request, res: express.Response) =>
    limitAccessTokenFailures(req, res, (): void => {
        res.set("WWW-Authenticate", 'Bearer error="invalid_token"');
        res.status(401).json({ error: Responses.OAuth.invalidAccessToken });
    });

export const getUserinfo = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
) => {
    try {
        const { authorization } = req.headers;

        if (authorization === undefined) {
            res.set("WWW-Authenticate", "Bearer");

            return res.status(401).json({ error: Responses.OAuth.missingAccessToken });
        }

        const token: string | null = hasOneAuthorization(req) ? accessTokenOf(authorization) : null;
        const stored = token ? await findOauthAccessToken(hashSessionToken(token)) : null;
        const user = stored ? await getUserById(String(stored.userId)) : null;

        if (!user || user.suspendedAt) {
            return await answerInvalidAccessToken(req, res);
        }

        return res.status(200).json(identityOf(user));
    } catch (error) {
        return next(error);
    }
};
