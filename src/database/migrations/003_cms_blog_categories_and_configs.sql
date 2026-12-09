-- Phase 5 Extension: Blog Categories & Sitewide Static/SEO Configurations (PostgreSQL)

CREATE TABLE IF NOT EXISTS cms_blog_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug VARCHAR(128) NOT NULL UNIQUE,
  name VARCHAR(200) NOT NULL,
  sector_slug VARCHAR(128),
  description TEXT NOT NULL DEFAULT '',
  hero_title VARCHAR(300) NOT NULL DEFAULT '',
  badge VARCHAR(128) NOT NULL DEFAULT '',
  seo_title VARCHAR(300) NOT NULL DEFAULT '',
  seo_description TEXT NOT NULL DEFAULT '',
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cms_site_configs (
  config_key VARCHAR(128) PRIMARY KEY,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cms_blog_categories_sector ON cms_blog_categories (sector_slug);
