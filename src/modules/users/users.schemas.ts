import { z } from "zod";

export const roleEnum = z.enum([
  "super_admin",
  "admin",
  "editor",
  "content_manager",
  "moderator",
]);

export const createUserSchema = z.object({
  email: z.string().trim().email().max(320),
  password: z
    .string()
    .min(12, "Password must be at least 12 characters")
    .max(256)
    .regex(/[A-Z]/, "Password must include an uppercase letter")
    .regex(/[a-z]/, "Password must include a lowercase letter")
    .regex(/[0-9]/, "Password must include a number"),
  fullName: z.string().trim().min(2).max(150),
  role: roleEnum,
});

export const updateUserRoleSchema = z.object({
  role: roleEnum,
});

export const updateUserStatusSchema = z.object({
  status: z.enum(["active", "suspended", "disabled"]),
});

export const userIdParamsSchema = z.object({
  id: z.string().uuid("Invalid user ID"),
});

export const listUsersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  role: roleEnum.optional(),
  status: z.enum(["active", "suspended", "disabled"]).optional(),
});
