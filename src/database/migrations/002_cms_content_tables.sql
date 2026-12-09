-- Phase 5 CMS Content Management Tables
-- Target Engine: PostgreSQL 18

CREATE TABLE IF NOT EXISTS cms_sectors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug VARCHAR(128) NOT NULL UNIQUE,
  name VARCHAR(200) NOT NULL,
  icon VARCHAR(64) NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'in_review', 'approved', 'published', 'scheduled', 'archived')),
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  seo JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cms_blogs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug VARCHAR(200) NOT NULL UNIQUE,
  title VARCHAR(300) NOT NULL,
  sector_slug VARCHAR(128) REFERENCES cms_sectors(slug) ON UPDATE CASCADE ON DELETE SET NULL,
  category_slug VARCHAR(128),
  summary TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'in_review', 'approved', 'published', 'scheduled', 'archived')),
  author_name VARCHAR(150) NOT NULL DEFAULT '',
  read_time VARCHAR(48) NOT NULL DEFAULT '5 min read',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  seo JSONB NOT NULL DEFAULT '{}'::jsonb,
  author_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cms_providers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug VARCHAR(160) NOT NULL UNIQUE,
  name VARCHAR(240) NOT NULL,
  primary_sector_slug VARCHAR(128) REFERENCES cms_sectors(slug) ON UPDATE CASCADE ON DELETE SET NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'in_review', 'approved', 'published', 'scheduled', 'archived')),
  profile JSONB NOT NULL DEFAULT '{}'::jsonb,
  seo JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cms_offerings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug VARCHAR(200) NOT NULL UNIQUE,
  name VARCHAR(240) NOT NULL,
  provider_slug VARCHAR(160) NOT NULL REFERENCES cms_providers(slug) ON UPDATE CASCADE ON DELETE RESTRICT,
  sector_slug VARCHAR(128) NOT NULL REFERENCES cms_sectors(slug) ON UPDATE CASCADE ON DELETE RESTRICT,
  category_slug VARCHAR(128) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'in_review', 'approved', 'published', 'scheduled', 'archived')),
  attributes JSONB NOT NULL DEFAULT '{}'::jsonb,
  seo JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cms_sectors_status ON cms_sectors (status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_cms_blogs_status ON cms_blogs (status, published_at DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_cms_blogs_sector ON cms_blogs (sector_slug, status);
CREATE INDEX IF NOT EXISTS idx_cms_providers_status ON cms_providers (status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_cms_providers_sector ON cms_providers (primary_sector_slug, status);
CREATE INDEX IF NOT EXISTS idx_cms_offerings_status ON cms_offerings (status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_cms_offerings_provider ON cms_offerings (provider_slug, status);
CREATE INDEX IF NOT EXISTS idx_cms_offerings_sector_cat ON cms_offerings (sector_slug, category_slug, status);
