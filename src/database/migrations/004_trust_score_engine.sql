-- TrustValue Trust Score Engine Schema (PostgreSQL 18)
-- Non-clashing trust_* namespace linked cleanly alongside cms_* tables.

DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
EXCEPTION
  WHEN OTHERS THEN
    -- Ignore when extension creation is restricted (e.g. embedded test runtimes or limited DB roles)
    NULL;
END $$;

CREATE TABLE IF NOT EXISTS trust_entities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug VARCHAR(180) NOT NULL UNIQUE,
  name VARCHAR(240) NOT NULL,
  level VARCHAR(24) NOT NULL DEFAULT 'BRAND'
    CHECK (level IN ('BRAND', 'PRODUCT', 'CATEGORY', 'ORG')),
  industry VARCHAR(64) NOT NULL DEFAULT 'universal',
  parent_id UUID REFERENCES trust_entities(id) ON DELETE SET NULL,
  google_place_id VARCHAR(200),
  website_url VARCHAR(500),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS trust_entity_aliases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id UUID NOT NULL REFERENCES trust_entities(id) ON DELETE CASCADE,
  alias VARCHAR(240) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (entity_id, alias)
);

CREATE TABLE IF NOT EXISTS trust_source_policies (
  source_id VARCHAR(64) PRIMARY KEY,
  tier VARCHAR(32) NOT NULL
    CHECK (tier IN ('FIRST_PARTY_USER', 'LICENSED_API', 'BRAND_CONNECTED', 'PUBLIC_DATASET', 'OFFICIAL_SPEC')),
  legal_status VARCHAR(24) NOT NULL DEFAULT 'PENDING_LEGAL'
    CHECK (legal_status IN ('APPROVED', 'PENDING_LEGAL', 'DISPLAY_ONLY', 'BLOCKED')),
  allow_storage BOOLEAN NOT NULL DEFAULT false,
  attribution_required BOOLEAN NOT NULL DEFAULT true,
  base_v DOUBLE PRECISION NOT NULL DEFAULT 0.5,
  base_sr DOUBLE PRECISION NOT NULL DEFAULT 0.6,
  max_a DOUBLE PRECISION NOT NULL DEFAULT 0.8,
  platform_bias DOUBLE PRECISION NOT NULL DEFAULT 0,
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS trust_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id UUID NOT NULL REFERENCES trust_entities(id) ON DELETE CASCADE,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  source_id VARCHAR(64) NOT NULL DEFAULT 'tv:reviews',
  external_id VARCHAR(200),
  author_ref VARCHAR(200) NOT NULL DEFAULT '',
  author_hash VARCHAR(64) NOT NULL DEFAULT '',
  rating SMALLINT CHECK (rating IS NULL OR (rating >= 1 AND rating <= 5)),
  body TEXT NOT NULL DEFAULT '',
  body_hash VARCHAR(64) NOT NULL DEFAULT '',
  source_url VARCHAR(500),
  verification VARCHAR(24) NOT NULL DEFAULT 'EMAIL'
    CHECK (verification IN ('EMAIL', 'PHONE', 'ID', 'POLICY', 'EXTERNAL')),
  authenticity DOUBLE PRECISION,
  auth_flags TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'VISIBLE', 'FILTERED', 'QUARANTINED')),
  observed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS trust_parameters (
  param_id VARCHAR(128) NOT NULL,
  version VARCHAR(32) NOT NULL,
  industry VARCHAR(64) NOT NULL DEFAULT 'universal',
  ontology_version VARCHAR(64) NOT NULL,
  definition JSONB NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'active'
    CHECK (status IN ('draft', 'active', 'deprecated')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (param_id, version)
);

CREATE TABLE IF NOT EXISTS trust_evidence (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id UUID NOT NULL REFERENCES trust_entities(id) ON DELETE CASCADE,
  review_id UUID REFERENCES trust_reviews(id) ON DELETE SET NULL,
  param_id VARCHAR(128) NOT NULL,
  param_version VARCHAR(32) NOT NULL,
  value DOUBLE PRECISION NOT NULL,
  source_type VARCHAR(24) NOT NULL
    CHECK (source_type IN ('REGULATOR', 'CUSTOMER', 'COMPANY', 'INDEPENDENT', 'TRANSACTION')),
  source_key VARCHAR(64) NOT NULL,
  observed_at TIMESTAMPTZ NOT NULL,
  signals JSONB NOT NULL,
  extractor_version VARCHAR(32) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS trust_score_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id UUID NOT NULL REFERENCES trust_entities(id) ON DELETE CASCADE,
  score DOUBLE PRECISION,
  confidence VARCHAR(16) NOT NULL CHECK (confidence IN ('HIGH', 'MEDIUM', 'LOW')),
  coverage DOUBLE PRECISION NOT NULL,
  trend VARCHAR(24) NOT NULL CHECK (trend IN ('IMPROVING', 'STABLE', 'DECLINING', 'INSUFFICIENT')),
  drivers JSONB NOT NULL DEFAULT '[]'::jsonb,
  missing_critical JSONB NOT NULL DEFAULT '[]'::jsonb,
  params_breakdown JSONB NOT NULL DEFAULT '[]'::jsonb,
  versions JSONB NOT NULL DEFAULT '{}'::jsonb,
  as_of TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS trust_calibration_labels (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id UUID REFERENCES trust_reviews(id) ON DELETE CASCADE,
  entity_id UUID REFERENCES trust_entities(id) ON DELETE SET NULL,
  is_fake BOOLEAN NOT NULL,
  labeled_claims JSONB NOT NULL DEFAULT '[]'::jsonb,
  predicted_a DOUBLE PRECISION,
  predicted_econf DOUBLE PRECISION,
  notes TEXT NOT NULL DEFAULT '',
  labeled_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trust_entities_industry ON trust_entities (industry, level);
CREATE UNIQUE INDEX IF NOT EXISTS idx_trust_reviews_source_ext
  ON trust_reviews (source_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_trust_reviews_entity_obs ON trust_reviews (entity_id, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_trust_reviews_body_hash ON trust_reviews (entity_id, body_hash);
CREATE INDEX IF NOT EXISTS idx_trust_parameters_industry ON trust_parameters (industry, status);
CREATE INDEX IF NOT EXISTS idx_trust_evidence_entity_param ON trust_evidence (entity_id, param_id, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_trust_snapshots_entity_asof ON trust_score_snapshots (entity_id, as_of DESC);
CREATE INDEX IF NOT EXISTS idx_trust_calibration_created ON trust_calibration_labels (created_at DESC);
