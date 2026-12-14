import { describe, expect, it } from "vitest";
import {
  loadBuiltInRegistries,
  toParamDefs,
} from "../../../src/modules/trust-score/registry/registryLoader.js";
import { createTestDatabase } from "../../helpers/testDb.js";

describe("TrustScore registries and migration 004", () => {
  it("validates built-in universal and insurance registries", () => {
    const registries = loadBuiltInRegistries();
    const industries = registries.map((r) => r.industry).sort();
    expect(industries).toEqual(["insurance", "universal"]);

    for (const reg of registries) {
      const defs = toParamDefs(reg);
      expect(defs.length).toBeGreaterThan(0);
    }
  });

  it("applies migration 004_trust_score_engine.sql without clashing with existing tables", async () => {
    const db = await createTestDatabase();
    try {
      const tables = await db.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = 'public' AND table_name LIKE 'trust_%'
         ORDER BY table_name ASC`,
      );
      const names = tables.rows.map((r) => r.table_name);
      expect(names).toEqual([
        "trust_calibration_labels",
        "trust_entities",
        "trust_entity_aliases",
        "trust_evidence",
        "trust_parameters",
        "trust_reviews",
        "trust_score_snapshots",
        "trust_source_policies",
      ]);
    } finally {
      await db.close();
    }
  });
});
