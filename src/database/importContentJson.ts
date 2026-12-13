import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getEnv } from "../config/env.js";
import { createLogger } from "../config/logger.js";
import {
  upsertBlog,
  upsertBlogCategory,
  upsertOffering,
  upsertProvider,
  upsertSector,
  upsertSiteConfig,
} from "../modules/content/content.repository.js";
import type { ContentStatus } from "../modules/content/content.schemas.js";
import { runMigrations } from "./migrate.js";
import { createDatabaseManager } from "./pool.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_CONTENT_DIR = path.resolve(__dirname, "../../../frontend/content");
const LEGACY_CONTENT_DIR = path.resolve(__dirname, "../../../content");
const DEFAULT_CONTENT_DIR = fs.existsSync(FRONTEND_CONTENT_DIR)
  ? FRONTEND_CONTENT_DIR
  : LEGACY_CONTENT_DIR;

function readJsonIfExists<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return null;
  return JSON.parse(raw) as T;
}

function normalizeStatus(status: unknown): ContentStatus {
  const valid = new Set([
    "draft",
    "in_review",
    "approved",
    "published",
    "scheduled",
    "archived",
  ]);
  return typeof status === "string" && valid.has(status)
    ? (status as ContentStatus)
    : "published";
}

async function importAllContent() {
  const env = getEnv();
  const logger = createLogger(env.LOG_LEVEL);
  const db = createDatabaseManager(env, logger);

  const contentDir = process.env.CONTENT_DIR || DEFAULT_CONTENT_DIR;
  if (!fs.existsSync(contentDir)) {
    throw new Error(`Content directory not found: ${contentDir}`);
  }

  try {
    await runMigrations(db);

    const adminRes = await db.query<{ id: string }>(
      "SELECT id FROM users ORDER BY created_at ASC LIMIT 1",
    );
    const actorId = adminRes.rows[0]?.id;
    if (!actorId) {
      throw new Error("No user found in database. Run `npm run seed` first.");
    }

    const counts = {
      sectors: 0,
      blogCategories: 0,
      blogs: 0,
      providers: 0,
      offerings: 0,
      configs: 0,
    };

    const validSectors = new Set<string>();
    const validProviders = new Set<string>();

    // 1. Sectors
    const sectorsDir = path.join(contentDir, "sectors");
    if (fs.existsSync(sectorsDir)) {
      const files = fs.readdirSync(sectorsDir).filter((f) => f.endsWith(".json")).sort();
      for (const file of files) {
        const raw = readJsonIfExists<Record<string, unknown>>(path.join(sectorsDir, file));
        if (!raw || typeof raw.slug !== "string") continue;
        const { slug, name, icon, description, status, seo, ...rest } = raw;
        await upsertSector(db, {
          slug,
          name: typeof name === "string" ? name : slug,
          icon: typeof icon === "string" ? icon : "",
          description: typeof description === "string" ? description : "",
          status: normalizeStatus(status),
          config: rest,
          seo: (seo && typeof seo === "object" ? seo : {}) as Record<string, unknown>,
          actorId,
        });
        validSectors.add(slug);
        counts.sectors++;
      }
    }

    // 2. Blog Categories
    const categories = readJsonIfExists<Array<Record<string, unknown>>>(
      path.join(contentDir, "blogs/categories.json"),
    );
    if (Array.isArray(categories)) {
      for (const cat of categories) {
        if (typeof cat.slug !== "string" || typeof cat.name !== "string") continue;
        await upsertBlogCategory(db, {
          slug: cat.slug,
          name: cat.name,
          sectorSlug: typeof cat.sectorSlug === "string" ? cat.sectorSlug : null,
          description: typeof cat.description === "string" ? cat.description : "",
          heroTitle: typeof cat.heroTitle === "string" ? cat.heroTitle : "",
          badge: typeof cat.badge === "string" ? cat.badge : "",
          seoTitle: typeof cat.seoTitle === "string" ? cat.seoTitle : "",
          seoDescription: typeof cat.seoDescription === "string" ? cat.seoDescription : "",
          actorId,
        });
        counts.blogCategories++;
      }
    }

    // 3. Blogs (posts/*.json + articles.json merged by slug)
    const blogMap = new Map<string, Record<string, unknown>>();
    const articles = readJsonIfExists<Array<Record<string, unknown>>>(
      path.join(contentDir, "blogs/articles.json"),
    );
    if (Array.isArray(articles)) {
      for (const a of articles) {
        if (typeof a.slug === "string") blogMap.set(a.slug, a);
      }
    }
    const postsDir = path.join(contentDir, "blogs/posts");
    if (fs.existsSync(postsDir)) {
      for (const file of fs.readdirSync(postsDir).filter((f) => f.endsWith(".json"))) {
        const post = readJsonIfExists<Record<string, unknown>>(path.join(postsDir, file));
        if (post && typeof post.slug === "string") {
          blogMap.set(post.slug, { ...(blogMap.get(post.slug) ?? {}), ...post });
        }
      }
    }

    for (const raw of blogMap.values()) {
      const slug = String(raw.slug);
      const sectorSlug =
        typeof raw.sector === "string" && validSectors.has(raw.sector) ? raw.sector : null;
      const metadata: Record<string, unknown> = {
        sectorRaw: raw.sector ?? null,
        authors: raw.authors ?? [],
        categoryName: raw.categoryName ?? null,
        featuredImage: raw.featuredImage ?? null,
        directAnswer: raw.directAnswer ?? null,
        faqData: raw.faqData ?? [],
        relatedSlugs: raw.relatedSlugs ?? [],
        relatedArticles: raw.relatedArticles ?? null,
        views: raw.views ?? 0,
        commentsCount: raw.commentsCount ?? 0,
        createdAt: raw.createdAt ?? null,
        updatedAt: raw.updatedAt ?? null,
        publishedAt: raw.publishedAt ?? null,
        lastEditedBy: raw.lastEditedBy ?? null,
      };
      await upsertBlog(db, {
        slug,
        title: typeof raw.title === "string" ? raw.title : slug,
        sectorSlug,
        categorySlug: typeof raw.categorySlug === "string" ? raw.categorySlug : null,
        summary: typeof raw.summary === "string" ? raw.summary : "",
        body:
          typeof raw.body === "string"
            ? raw.body
            : typeof raw.content === "string"
              ? raw.content
              : "",
        status: normalizeStatus(raw.status),
        authorName: typeof raw.author === "string" ? raw.author : "",
        readTime: typeof raw.readTime === "string" ? raw.readTime : "5 min read",
        metadata,
        seo: (raw.seo && typeof raw.seo === "object" ? raw.seo : {}) as Record<string, unknown>,
        actorId,
      });
      counts.blogs++;
    }

    // 4. Providers
    const providers = readJsonIfExists<Array<Record<string, unknown>>>(
      path.join(contentDir, "providers.json"),
    );
    if (Array.isArray(providers)) {
      for (const p of providers) {
        if (typeof p.slug !== "string" || typeof p.name !== "string") continue;
        const sectorKeys =
          p.sectors && typeof p.sectors === "object"
            ? Object.keys(p.sectors as Record<string, unknown>)
            : [];
        const matchedSector = sectorKeys.find((s) => validSectors.has(s)) ?? null;
        await upsertProvider(db, {
          slug: p.slug,
          name: p.name,
          primarySectorSlug: matchedSector,
          status: "published",
          profile: {
            type: p.type ?? "Brand",
            parentGroup: p.parentGroup ?? null,
            website: p.website ?? null,
            sectors: p.sectors ?? {},
          },
          seo: {},
          actorId,
        });
        validProviders.add(p.slug);
        counts.providers++;
      }
    }

    // 5. Offerings
    const offeringsDir = path.join(contentDir, "offerings");
    if (fs.existsSync(offeringsDir)) {
      const files = fs.readdirSync(offeringsDir).filter((f) => f.endsWith(".json")).sort();
      for (const file of files) {
        const sectorFromFile = path.basename(file, ".json");
        const list = readJsonIfExists<Array<Record<string, unknown>>>(
          path.join(offeringsDir, file),
        );
        if (!Array.isArray(list)) continue;
        for (const off of list) {
          if (typeof off.slug !== "string" || typeof off.name !== "string") continue;
          const sectorSlug =
            typeof off.sector === "string" ? off.sector : sectorFromFile;
          const providerSlug = typeof off.provider === "string" ? off.provider : "";
          if (!validSectors.has(sectorSlug) || !validProviders.has(providerSlug)) {
            logger.warn("Skipping offering with unresolved sector/provider FK", {
              slug: off.slug,
              sectorSlug,
              providerSlug,
            });
            continue;
          }
          await upsertOffering(db, {
            slug: off.slug,
            name: off.name,
            providerSlug,
            sectorSlug,
            categorySlug:
              typeof off.primaryCategory === "string" ? off.primaryCategory : "general",
            status: normalizeStatus(off.status),
            attributes: {
              attributes: off.attributes ?? {},
              variants: off.variants ?? [],
              summary: off.summary ?? "",
              aboutContent: off.aboutContent ?? [],
              extraCategories: off.extraCategories ?? [],
              cities: off.cities ?? [],
              pros: off.pros ?? [],
              cons: off.cons ?? [],
              faqs: off.faqs ?? [],
              sources: off.sources ?? [],
              lastVerified: off.lastVerified ?? null,
            },
            seo: {},
            actorId,
          });
          counts.offerings++;
        }
      }
    }

    // 6. Sitewide SEO, Static Pages & Shared Configs
    const seoConfig = readJsonIfExists<Record<string, unknown>>(
      path.join(contentDir, "seo/seo-config.json"),
    );
    const robotsTxt = fs.existsSync(path.join(contentDir, "seo/robots.txt"))
      ? fs.readFileSync(path.join(contentDir, "seo/robots.txt"), "utf8")
      : "";
    const llmsTxt = fs.existsSync(path.join(contentDir, "seo/llms.txt"))
      ? fs.readFileSync(path.join(contentDir, "seo/llms.txt"), "utf8")
      : "";

    if (seoConfig) {
      await upsertSiteConfig(
        db,
        "seo_config",
        { ...seoConfig, robotsTxt, llmsTxt },
        actorId,
      );
      counts.configs++;
    }

    const staticMappings: Array<[string, string]> = [
      ["static_home", "static/home.json"],
      ["static_blog", "static/blog.json"],
      ["cities", "cities.json"],
      ["compare", "compare.json"],
      ["redirects", "redirects.json"],
      ["reserved", "_reserved.json"],
    ];

    for (const [key, relPath] of staticMappings) {
      const data = readJsonIfExists<unknown>(path.join(contentDir, relPath));
      if (data !== null) {
        const payload = Array.isArray(data)
          ? { items: data }
          : (data as Record<string, unknown>);
        await upsertSiteConfig(db, key, payload, actorId);
        counts.configs++;
      }
    }

    logger.info("Content JSON successfully imported into SQL", {
      dialect: db.dialect,
      counts,
    });
  } finally {
    await db.close();
  }
}

importAllContent().catch((err: unknown) => {
  console.error("Failed to import content JSON:", err);
  process.exitCode = 1;
});
