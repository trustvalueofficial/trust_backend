import { z } from "zod";

export const loginSchema = z.object({
  email: z.string().trim().email("Valid email is required").max(320),
  password: z.string().min(8, "Password must be at least 8 characters").max(256),
});

export const refreshSchema = z.object({
  refreshToken: z.string().trim().min(16).max(512).optional(),
});

export const logoutSchema = z.object({
  refreshToken: z.string().trim().min(16).max(512).optional(),
});

export type LoginInput = z.infer<typeof loginSchema>;
