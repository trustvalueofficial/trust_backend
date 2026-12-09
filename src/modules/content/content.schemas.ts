import { z } from "zod";

export const contentStatusSchema = z.enum([
  "draft",
  "in_review",
  "approved",
  "published",
  "scheduled",
  "archived",
]);

export type ContentStatus = z.infer<typeof contentStatusSchema>;

export const slugSchema = z
  .string()
  .trim()
  .min(2)
  .max(200)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Slug must be lowercase alphanumeric with hyphens");

export const seoMetadataSchema = z
  .object({
    title: z.string().max(200).optional(),
    description: z.string().max(500).optional(),
    canonicalUrl: z.string().url().optional(),
    focusKeyword: z.string().max(120).optional(),
    keywords: z.array(z.string().max(80)).max(30).optional(),
    ogImage: z.string().max(500).optional(),
    noIndex: z.boolean().optional(),
    schemaType: z
      .enum(["Article", "WebPage", "GovernmentService", "FAQPage", "Product"])
      .optional(),
  })
  .default({});

export const contentListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(1000).default(50),
  status: contentStatusSchema.optional(),
  sectorSlug: slugSchema.optional(),
  providerSlug: slugSchema.optional(),
  search: z.string().trim().min(1).max(120).optional(),
});

export const upsertBlogCategorySchema = z.object({
  slug: slugSchema,
  name: z.string().trim().min(2).max(200),
  sectorSlug: z.string().trim().max(128).nullable().optional(),
  description: z.string().max(2000).default(""),
  heroTitle: z.string().max(300).default(""),
  badge: z.string().max(128).default(""),
  seoTitle: z.string().max(300).default(""),
  seoDescription: z.string().max(1000).default(""),
});

export const siteConfigKeySchema = z.enum([
  "seo_config",
  "static_home",
  "static_blog",
  "cities",
  "compare",
  "redirects",
  "reserved",
]);

export const upsertSiteConfigSchema = z.object({
  payload: z.record(z.unknown()),
});

export const upsertSectorSchema = z.object({
  slug: slugSchema,
  name: z.string().trim().min(2).max(200),
  icon: z.string().trim().max(64).default(""),
  description: z.string().max(2000).default(""),
  status: contentStatusSchema.default("draft"),
  config: z.record(z.unknown()).default({}),
  seo: seoMetadataSchema,
});

export const upsertBlogSchema = z.object({
  slug: slugSchema,
  title: z.string().trim().min(3).max(300),
  sectorSlug: slugSchema.nullable().optional(),
  categorySlug: z.string().trim().max(128).nullable().optional(),
  summary: z.string().max(2000).default(""),
  body: z.string().max(200000).default(""),
  status: contentStatusSchema.default("draft"),
  authorName: z.string().trim().max(150).default(""),
  readTime: z.string().trim().max(48).default("5 min read"),
  metadata: z.record(z.unknown()).default({}),
  seo: seoMetadataSchema,
});

export const upsertProviderSchema = z.object({
  slug: slugSchema,
  name: z.string().trim().min(2).max(240),
  primarySectorSlug: slugSchema.nullable().optional(),
  status: contentStatusSchema.default("draft"),
  profile: z.record(z.unknown()).default({}),
  seo: seoMetadataSchema,
});

export const upsertOfferingSchema = z.object({
  slug: slugSchema,
  name: z.string().trim().min(2).max(240),
  providerSlug: slugSchema,
  sectorSlug: slugSchema,
  categorySlug: z.string().trim().min(1).max(128),
  status: contentStatusSchema.default("draft"),
  attributes: z.record(z.unknown()).default({}),
  seo: seoMetadataSchema,
});
