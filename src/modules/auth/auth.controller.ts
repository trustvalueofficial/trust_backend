import type { CookieOptions, Request, Response } from "express";
import type { AppEnv } from "../../config/env.js";
import type { StructuredLogger } from "../../config/logger.js";
import {
  ACCESS_COOKIE_NAME,
  CSRF_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
} from "../../middlewares/auth.js";
import type { DbManager } from "../../types/index.js";
import { AppError } from "../../utils/AppError.js";
import { sendSuccess } from "../../utils/apiResponse.js";
import { generateOpaqueToken } from "../../utils/security.js";
import { extractRequestContext } from "../audit/audit.service.js";
import { loginSchema, logoutSchema, refreshSchema } from "./auth.schemas.js";
import { createAuthService } from "./auth.service.js";

function setSessionCookies(
  res: Response,
  env: AppEnv,
  accessToken: string,
  refreshToken: string,
): string {
  const baseOptions: CookieOptions = {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAME_SITE,
    ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
  };

  res.cookie(ACCESS_COOKIE_NAME, accessToken, {
    ...baseOptions,
    path: "/",
    maxAge: env.JWT_ACCESS_TTL_SECONDS * 1000,
  });

  res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
    ...baseOptions,
    path: "/api/v1/auth",
    maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
  });

  const csrfToken = generateOpaqueToken(24);
  res.cookie(CSRF_COOKIE_NAME, csrfToken, {
    httpOnly: false,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAME_SITE,
    ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
    path: "/",
    maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
  });

  return csrfToken;
}

function clearSessionCookies(res: Response, env: AppEnv): void {
  const baseOptions: CookieOptions = {
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAME_SITE,
    ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
  };

  res.clearCookie(ACCESS_COOKIE_NAME, { ...baseOptions, httpOnly: true, path: "/" });
  res.clearCookie(REFRESH_COOKIE_NAME, {
    ...baseOptions,
    httpOnly: true,
    path: "/api/v1/auth",
  });
  res.clearCookie(CSRF_COOKIE_NAME, { ...baseOptions, httpOnly: false, path: "/" });
}

export function createAuthController(env: AppEnv, db: DbManager, logger: StructuredLogger) {
  const authService = createAuthService(env, db, logger);

  return {
    async login(req: Request, res: Response): Promise<void> {
      const { email, password } = loginSchema.parse(req.body);
      const session = await authService.login(email, password, extractRequestContext(req));
      const csrfToken = setSessionCookies(res, env, session.accessToken, session.refreshToken);

      sendSuccess(
        res,
        {
          user: session.user,
          accessToken: session.accessToken,
          refreshToken: session.refreshToken,
          expiresInSeconds: session.expiresInSeconds,
          csrfToken,
        },
        "Login successful",
      );
    },

    async refresh(req: Request, res: Response): Promise<void> {
      const parsed = refreshSchema.parse(req.body ?? {});
      const cookieToken =
        typeof req.cookies?.[REFRESH_COOKIE_NAME] === "string"
          ? req.cookies[REFRESH_COOKIE_NAME]
          : undefined;
      const rawRefreshToken = parsed.refreshToken ?? cookieToken;

      if (!rawRefreshToken) {
        throw AppError.unauthorized("Refresh token is required", "REFRESH_TOKEN_MISSING");
      }

      const session = await authService.refresh(rawRefreshToken, extractRequestContext(req));
      const csrfToken = setSessionCookies(res, env, session.accessToken, session.refreshToken);

      sendSuccess(
        res,
        {
          user: session.user,
          accessToken: session.accessToken,
          refreshToken: session.refreshToken,
          expiresInSeconds: session.expiresInSeconds,
          csrfToken,
        },
        "Session refreshed",
      );
    },

    async logout(req: Request, res: Response): Promise<void> {
      const parsed = logoutSchema.parse(req.body ?? {});
      const cookieToken =
        typeof req.cookies?.[REFRESH_COOKIE_NAME] === "string"
          ? req.cookies[REFRESH_COOKIE_NAME]
          : undefined;
      const rawRefreshToken = parsed.refreshToken ?? cookieToken;

      await authService.logout(rawRefreshToken, extractRequestContext(req));
      clearSessionCookies(res, env);
      sendSuccess(res, { loggedOut: true }, "Logged out successfully");
    },

    async logoutAll(req: Request, res: Response): Promise<void> {
      if (!req.user) {
        throw AppError.unauthorized();
      }
      await authService.logoutAll(req.user.id, extractRequestContext(req));
      clearSessionCookies(res, env);
      sendSuccess(res, { loggedOutAll: true }, "All sessions revoked");
    },

    me(req: Request, res: Response): void {
      if (!req.user) {
        throw AppError.unauthorized();
      }
      sendSuccess(res, { user: req.user }, "Authenticated user retrieved");
    },
  };
}
