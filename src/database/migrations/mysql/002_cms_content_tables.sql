-- Phase 5 CMS Content Tables (MySQL 8.0 / MariaDB 10.4+ Local Dev Dialect)

CREATE TABLE IF NOT EXISTS cms_sectors (
  id CHAR(36) PRIMARY KEY,
  slug VARCHAR(128) NOT NULL UNIQUE,
  name VARCHAR(200) NOT NULL,
  icon VARCHAR(64) NOT NULL DEFAULT '',
  description TEXT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'draft',
  config LONGTEXT NOT NULL,
  seo LONGTEXT NOT NULL,
  updated_by CHAR(36) NULL,
  published_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT fk_sectors_user FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cms_blogs (
  id CHAR(36) PRIMARY KEY,
  slug VARCHAR(191) NOT NULL UNIQUE,
  title VARCHAR(300) NOT NULL,
  sector_slug VARCHAR(128) NULL,
  category_slug VARCHAR(128) NULL,
  summary TEXT NOT NULL,
  body LONGTEXT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'draft',
  author_name VARCHAR(150) NOT NULL DEFAULT '',
  read_time VARCHAR(48) NOT NULL DEFAULT '5 min read',
  metadata LONGTEXT NOT NULL,
  seo LONGTEXT NOT NULL,
  author_user_id CHAR(36) NULL,
  updated_by CHAR(36) NULL,
  published_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT fk_blogs_sector FOREIGN KEY (sector_slug) REFERENCES cms_sectors(slug) ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT fk_blogs_author FOREIGN KEY (author_user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_blogs_updater FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cms_providers (
  id CHAR(36) PRIMARY KEY,
  slug VARCHAR(160) NOT NULL UNIQUE,
  name VARCHAR(240) NOT NULL,
  primary_sector_slug VARCHAR(128) NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'draft',
  profile LONGTEXT NOT NULL,
  seo LONGTEXT NOT NULL,
  updated_by CHAR(36) NULL,
  published_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT fk_providers_sector FOREIGN KEY (primary_sector_slug) REFERENCES cms_sectors(slug) ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT fk_providers_updater FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cms_offerings (
  id CHAR(36) PRIMARY KEY,
  slug VARCHAR(191) NOT NULL UNIQUE,
  name VARCHAR(240) NOT NULL,
  provider_slug VARCHAR(160) NOT NULL,
  sector_slug VARCHAR(128) NOT NULL,
  category_slug VARCHAR(128) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'draft',
  attributes LONGTEXT NOT NULL,
  seo LONGTEXT NOT NULL,
  updated_by CHAR(36) NULL,
  published_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT fk_offerings_provider FOREIGN KEY (provider_slug) REFERENCES cms_providers(slug) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_offerings_sector FOREIGN KEY (sector_slug) REFERENCES cms_sectors(slug) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_offerings_updater FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_cms_sectors_status ON cms_sectors (status, updated_at);
CREATE INDEX idx_cms_blogs_status ON cms_blogs (status, published_at, updated_at);
CREATE INDEX idx_cms_blogs_sector ON cms_blogs (sector_slug, status);
CREATE INDEX idx_cms_providers_status ON cms_providers (status, updated_at);
CREATE INDEX idx_cms_providers_sector ON cms_providers (primary_sector_slug, status);
CREATE INDEX idx_cms_offerings_status ON cms_offerings (status, updated_at);
CREATE INDEX idx_cms_offerings_provider ON cms_offerings (provider_slug, status);
CREATE INDEX idx_cms_offerings_sector_cat ON cms_offerings (sector_slug, category_slug, status);
