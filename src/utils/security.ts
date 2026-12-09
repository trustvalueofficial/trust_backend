import { Algorithm, hash, verify } from "@node-rs/argon2";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import jwt from "jsonwebtoken";
import type { AppEnv } from "../config/env.js";
import type { RoleName } from "../types/index.js";

const ARGON2_OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19456, // 19 MiB (OWASP baseline)
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
};

// Pre-computed dummy Argon2id hash to mitigate user enumeration via timing
const DUMMY_ARGON2_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

export async function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(storedHash: string, candidate: string): Promise<boolean> {
  try {
    return await verify(storedHash, candidate);
  } catch {
    return false;
  }
}

export async function verifyDummyPassword(candidate: string): Promise<void> {
  await verifyPassword(DUMMY_ARGON2_HASH, candidate);
}

export function generateOpaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function safeTimingEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

export interface AccessTokenClaims {
  sub: string;
  email: string;
  role: RoleName;
  jti: string;
  iat?: number;
  exp?: number;
}

export function signAccessToken(
  payload: Omit<AccessTokenClaims, "jti" | "iat" | "exp">,
  env: AppEnv,
): string {
  return jwt.sign(
    {
      email: payload.email,
      role: payload.role,
    },
    env.JWT_ACCESS_SECRET,
    {
      algorithm: "HS256",
      expiresIn: env.JWT_ACCESS_TTL_SECONDS,
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
      subject: payload.sub,
      jwtid: generateOpaqueToken(16),
    },
  );
}

export function verifyAccessToken(token: string, env: AppEnv): AccessTokenClaims {
  const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, {
    algorithms: ["HS256"],
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
  });

  if (typeof decoded === "string" || !decoded.sub) {
    throw new Error("Invalid access token payload");
  }

  return decoded as unknown as AccessTokenClaims;
}
