-- Phase 5 Extension: Blog Categories & Sitewide Static/SEO Configurations (MySQL / MariaDB)

CREATE TABLE IF NOT EXISTS cms_blog_categories (
  id CHAR(36) PRIMARY KEY,
  slug VARCHAR(128) NOT NULL UNIQUE,
  name VARCHAR(200) NOT NULL,
  sector_slug VARCHAR(128) NULL,
  description TEXT NOT NULL,
  hero_title VARCHAR(300) NOT NULL DEFAULT '',
  badge VARCHAR(128) NOT NULL DEFAULT '',
  seo_title VARCHAR(300) NOT NULL DEFAULT '',
  seo_description TEXT NOT NULL,
  updated_by CHAR(36) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT fk_blog_cats_updater FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cms_site_configs (
  config_key VARCHAR(128) PRIMARY KEY,
  payload LONGTEXT NOT NULL,
  updated_by CHAR(36) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT fk_site_configs_updater FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_cms_blog_categories_sector ON cms_blog_categories (sector_slug);
