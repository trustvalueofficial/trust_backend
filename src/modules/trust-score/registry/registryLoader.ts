import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { ParamDef } from "../engine/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const registryParamSchema = z
  .object({
    paramId: z.string().trim().min(3).max(128),
    pillar: z.string().trim().min(2).max(64),
    dataType: z.string().trim().min(2).max(32),
    unit: z.string().trim().min(1).max(32),
    directionality: z.enum(["HIGHER_BETTER", "LOWER_BETTER", "CONTEXTUAL_ONLY"]),
    normalization: z
      .object({
        min: z.number().finite(),
        max: z.number().finite(),
      })
      .refine((n) => n.max > n.min, "normalization.max must be greater than min"),
    halfLifeMonths: z.number().positive().max(120),
    weight: z.number().min(0).max(1),
    criticality: z.enum(["CRITICAL", "MEDIUM", "LOW"]),
  })
  .strict();

export const registryFileSchema = z.object({
  ontologyVersion: z.string().trim().min(3).max(64),
  industry: z.string().trim().min(2).max(64).optional(),
  params: z.array(registryParamSchema).min(1),
});

export type RegistryParam = z.infer<typeof registryParamSchema>;
export type RegistryFile = z.infer<typeof registryFileSchema>;

export function loadRegistryFromFile(filePath: string): RegistryFile {
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
  return registryFileSchema.parse(raw);
}

export function loadBuiltInRegistries(registryDir = __dirname): RegistryFile[] {
  if (!fs.existsSync(registryDir)) return [];
  const files = fs
    .readdirSync(registryDir)
    .filter((f) => f.endsWith(".json"))
    .sort();
  return files.map((file) => {
    const parsed = loadRegistryFromFile(path.join(registryDir, file));
    const inferredIndustry = file.split(".")[0] || "universal";
    return {
      ...parsed,
      industry: parsed.industry ?? inferredIndustry,
    };
  });
}

export function toParamDefs(registry: RegistryFile): ParamDef[] {
  return registry.params.map((p) => ({
    paramId: p.paramId,
    pillar: p.pillar,
    directionality: p.directionality,
    normalization: p.normalization,
    halfLifeMonths: p.halfLifeMonths,
    weight: p.weight,
    criticality: p.criticality,
  }));
}
