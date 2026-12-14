-- TrustValue Trust Score Engine Schema (MySQL 8.0 / MariaDB 10.4+ Local Dev Dialect)

CREATE TABLE IF NOT EXISTS trust_entities (
  id CHAR(36) PRIMARY KEY,
  slug VARCHAR(180) NOT NULL UNIQUE,
  name VARCHAR(240) NOT NULL,
  level VARCHAR(24) NOT NULL DEFAULT 'BRAND',
  industry VARCHAR(64) NOT NULL DEFAULT 'universal',
  parent_id CHAR(36) NULL,
  google_place_id VARCHAR(200) NULL,
  website_url VARCHAR(500) NULL,
  metadata LONGTEXT NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CONSTRAINT fk_trust_entity_parent FOREIGN KEY (parent_id) REFERENCES trust_entities(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS trust_entity_aliases (
  id CHAR(36) PRIMARY KEY,
  entity_id CHAR(36) NOT NULL,
  alias VARCHAR(191) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_trust_entity_alias (entity_id, alias),
  CONSTRAINT fk_trust_alias_entity FOREIGN KEY (entity_id) REFERENCES trust_entities(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS trust_source_policies (
  source_id VARCHAR(64) PRIMARY KEY,
  tier VARCHAR(32) NOT NULL,
  legal_status VARCHAR(24) NOT NULL DEFAULT 'PENDING_LEGAL',
  allow_storage TINYINT(1) NOT NULL DEFAULT 0,
  attribution_required TINYINT(1) NOT NULL DEFAULT 1,
  base_v DOUBLE NOT NULL DEFAULT 0.5,
  base_sr DOUBLE NOT NULL DEFAULT 0.6,
  max_a DOUBLE NOT NULL DEFAULT 0.8,
  platform_bias DOUBLE NOT NULL DEFAULT 0,
  config LONGTEXT NOT NULL,
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS trust_reviews (
  id CHAR(36) PRIMARY KEY,
  entity_id CHAR(36) NOT NULL,
  user_id CHAR(36) NULL,
  source_id VARCHAR(64) NOT NULL DEFAULT 'tv:reviews',
  external_id VARCHAR(191) NULL,
  author_ref VARCHAR(200) NOT NULL DEFAULT '',
  author_hash VARCHAR(64) NOT NULL DEFAULT '',
  rating TINYINT NULL,
  body TEXT NOT NULL,
  body_hash VARCHAR(64) NOT NULL DEFAULT '',
  source_url VARCHAR(500) NULL,
  verification VARCHAR(24) NOT NULL DEFAULT 'EMAIL',
  authenticity DOUBLE NULL,
  auth_flags LONGTEXT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING',
  observed_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_trust_reviews_source_ext (source_id, external_id),
  CONSTRAINT fk_trust_reviews_entity FOREIGN KEY (entity_id) REFERENCES trust_entities(id) ON DELETE CASCADE,
  CONSTRAINT fk_trust_reviews_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS trust_parameters (
  param_id VARCHAR(128) NOT NULL,
  version VARCHAR(32) NOT NULL,
  industry VARCHAR(64) NOT NULL DEFAULT 'universal',
  ontology_version VARCHAR(64) NOT NULL,
  definition LONGTEXT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'active',
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (param_id, version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS trust_evidence (
  id CHAR(36) PRIMARY KEY,
  entity_id CHAR(36) NOT NULL,
  review_id CHAR(36) NULL,
  param_id VARCHAR(128) NOT NULL,
  param_version VARCHAR(32) NOT NULL,
  value DOUBLE NOT NULL,
  source_type VARCHAR(24) NOT NULL,
  source_key VARCHAR(64) NOT NULL,
  observed_at DATETIME(6) NOT NULL,
  signals LONGTEXT NOT NULL,
  extractor_version VARCHAR(32) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CONSTRAINT fk_trust_evidence_entity FOREIGN KEY (entity_id) REFERENCES trust_entities(id) ON DELETE CASCADE,
  CONSTRAINT fk_trust_evidence_review FOREIGN KEY (review_id) REFERENCES trust_reviews(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS trust_score_snapshots (
  id CHAR(36) PRIMARY KEY,
  entity_id CHAR(36) NOT NULL,
  score DOUBLE NULL,
  confidence VARCHAR(16) NOT NULL,
  coverage DOUBLE NOT NULL,
  trend VARCHAR(24) NOT NULL,
  drivers LONGTEXT NOT NULL,
  missing_critical LONGTEXT NOT NULL,
  params_breakdown LONGTEXT NOT NULL,
  versions LONGTEXT NOT NULL,
  as_of DATETIME(6) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CONSTRAINT fk_trust_snapshots_entity FOREIGN KEY (entity_id) REFERENCES trust_entities(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS trust_calibration_labels (
  id CHAR(36) PRIMARY KEY,
  review_id CHAR(36) NULL,
  entity_id CHAR(36) NULL,
  is_fake TINYINT(1) NOT NULL,
  labeled_claims LONGTEXT NOT NULL,
  predicted_a DOUBLE NULL,
  predicted_econf DOUBLE NULL,
  notes TEXT NOT NULL,
  labeled_by CHAR(36) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CONSTRAINT fk_trust_cal_review FOREIGN KEY (review_id) REFERENCES trust_reviews(id) ON DELETE CASCADE,
  CONSTRAINT fk_trust_cal_entity FOREIGN KEY (entity_id) REFERENCES trust_entities(id) ON DELETE SET NULL,
  CONSTRAINT fk_trust_cal_user FOREIGN KEY (labeled_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_trust_entities_industry ON trust_entities (industry, level);
CREATE INDEX idx_trust_reviews_entity_obs ON trust_reviews (entity_id, observed_at);
CREATE INDEX idx_trust_reviews_body_hash ON trust_reviews (entity_id, body_hash);
CREATE INDEX idx_trust_parameters_industry ON trust_parameters (industry, status);
CREATE INDEX idx_trust_evidence_entity_param ON trust_evidence (entity_id, param_id, observed_at);
CREATE INDEX idx_trust_snapshots_entity_asof ON trust_score_snapshots (entity_id, as_of);
CREATE INDEX idx_trust_calibration_created ON trust_calibration_labels (created_at);
