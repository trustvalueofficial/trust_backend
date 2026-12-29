import { z } from "zod";

export const slugSchema = z
  .string()
  .trim()
  .min(2)
  .max(180)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Slug must be lowercase alphanumeric with hyphens");

export const upsertEntitySchema = z.object({
  slug: slugSchema,
  name: z.string().trim().min(2).max(240),
  level: z.enum(["BRAND", "PRODUCT", "CATEGORY", "ORG"]).default("BRAND"),
  industry: z.string().trim().min(2).max(64).default("universal"),
  parentId: z.string().uuid().nullable().optional(),
  googlePlaceId: z.string().trim().max(200).nullable().optional(),
  websiteUrl: z.string().trim().url().max(500).nullable().optional(),
  aliases: z.array(z.string().trim().min(1).max(240)).max(25).optional(),
  metadata: z.record(z.unknown()).default({}),
});

export const submitReviewSchema = z
  .object({
    entitySlug: slugSchema,
    entityName: z.string().trim().min(2).max(240).optional(),
    entityLevel: z.enum(["BRAND", "PRODUCT", "CATEGORY", "ORG"]).optional(),
    industry: z.string().trim().min(2).max(64).optional(),
    parentSlug: slugSchema.optional(),
    parentName: z.string().trim().min(2).max(240).optional(),
    hqHint: z.string().trim().min(2).max(240).optional(),
    rating: z.number().int().min(1).max(5).optional(),
    body: z.string().trim().max(5000).default(""),
    verification: z.enum(["EMAIL", "PHONE", "ID", "POLICY", "EXTERNAL"]).optional(),
    authorName: z.string().trim().max(120).optional(),
    proofId: z.string().trim().max(120).optional(),
    deviceFingerprint: z.string().trim().max(128).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.rating === undefined && data.body.trim().length < 10) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Provide either a 1-5 rating or a review of at least 10 characters",
        path: ["body"],
      });
    }
  });

export const collectSourcesSchema = z.object({
  sources: z
    .array(z.enum(["google_places", "reddit", "web_pages"]))
    .min(1)
    .default(["google_places", "reddit", "web_pages"]),
  googlePlaceId: z.string().trim().max(200).optional(),
  webUrls: z.array(z.string().trim().url().max(500)).max(5).optional(),
  redditQuery: z.string().trim().min(2).max(200).optional(),
  asOf: z.string().datetime().optional(),
});

export const updateSourcePolicySchema = z.object({
  legalStatus: z.enum(["APPROVED", "PENDING_LEGAL", "DISPLAY_ONLY", "BLOCKED"]),
  allowStorage: z.boolean().optional(),
  baseV: z.number().min(0.1).max(1).optional(),
  baseSR: z.number().min(0.1).max(1).optional(),
  maxA: z.number().min(0.1).max(1).optional(),
  platformBias: z.number().min(-50).max(50).optional(),
});

export const calibrationLabelSchema = z.object({
  isFake: z.boolean(),
  labeledClaims: z
    .array(
      z.object({
        paramId: z.string().trim().min(2).max(128),
        value: z.number().finite(),
      }),
    )
    .default([]),
  notes: z.string().trim().max(1000).default(""),
});

export const publicGetQuerySchema = z.object({
  name: z.string().trim().min(2).max(240).optional(),
  level: z.enum(["BRAND", "PRODUCT", "CATEGORY", "ORG"]).optional(),
  industry: z.string().trim().min(2).max(64).optional(),
  parentSlug: slugSchema.optional(),
  parentName: z.string().trim().min(2).max(240).optional(),
  hqHint: z.string().trim().min(2).max(240).optional(),
  googlePlaceId: z.string().trim().min(4).max(200).optional(),
  sync: z.enum(["auto", "force", "none"]).optional(),
});

export const publicListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  industry: z.string().trim().min(1).max(64).optional(),
  search: z.string().trim().min(1).max(120).optional(),
});

export const calibrateRunSchema = z.object({
  applyBiasUpdates: z.boolean().default(false),
});
