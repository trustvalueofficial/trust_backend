import type { Request, Response } from "express";
import type { AppEnv } from "../../config/env.js";
import type { StructuredLogger } from "../../config/logger.js";
import type { DbManager } from "../../types/index.js";
import { sendSuccess } from "../../utils/apiResponse.js";
import { extractRequestContext } from "../audit/audit.service.js";
import {
  calibrateRunSchema,
  calibrationLabelSchema,
  collectSourcesSchema,
  publicGetQuerySchema,
  publicListQuerySchema,
  slugSchema,
  submitReviewSchema,
  updateSourcePolicySchema,
  upsertEntitySchema,
} from "./trustScore.schemas.js";
import {
  collectExternalSourcesService,
  getPublicTrustScoreBySlug,
  labelCalibrationReviewService,
  listAuditQueueService,
  listPublicTrustScores,
  listSourcePoliciesService,
  recomputeEntitySnapshot,
  runCalibrationService,
  submitUserReviewService,
  updateSourcePolicyService,
  upsertTrustEntityService,
} from "./trustScore.service.js";
import { getEntityBySlug } from "./trustScore.repository.js";
import { AppError } from "../../utils/AppError.js";

export function createTrustScoreController(env: AppEnv, db: DbManager, logger: StructuredLogger) {
  return {
    listPublic: async (req: Request, res: Response) => {
      const filters = publicListQuerySchema.parse(req.query);
      const result = await listPublicTrustScores(db, filters);
      sendSuccess(res, result.items, "Trust score entities retrieved", 200, {
        page: filters.page,
        limit: filters.limit,
        total: result.total,
        totalPages: Math.max(1, Math.ceil(result.total / filters.limit)),
      });
    },

    getPublicBySlug: async (req: Request, res: Response) => {
      const slug = slugSchema.parse(req.params.slug);
      const query = publicGetQuerySchema.parse(req.query);
      const data = await getPublicTrustScoreBySlug(db, slug, env, query);
      sendSuccess(res, data, "Trust score retrieved");
    },

    submitReview: async (req: Request, res: Response) => {
      const input = submitReviewSchema.parse(req.body);
      const data = await submitUserReviewService(
        db,
        env,
        logger,
        input,
        req.user,
        extractRequestContext(req),
      );
      sendSuccess(res, data, "Review processed", 201);
    },

    upsertEntity: async (req: Request, res: Response) => {
      const input = upsertEntitySchema.parse(req.body);
      const data = await upsertTrustEntityService(
        db,
        logger,
        input,
        req.user!.id,
        extractRequestContext(req),
      );
      sendSuccess(res, data, "Trust entity saved");
    },

    collectSources: async (req: Request, res: Response) => {
      const slug = slugSchema.parse(req.params.slug);
      const input = collectSourcesSchema.parse(req.body ?? {});
      const data = await collectExternalSourcesService(
        db,
        env,
        logger,
        slug,
        input,
        req.user!.id,
        extractRequestContext(req),
      );
      sendSuccess(res, data, "External source collection completed");
    },

    recomputeScore: async (req: Request, res: Response) => {
      const slug = slugSchema.parse(req.params.slug);
      const entity = await getEntityBySlug(db, slug);
      if (!entity) {
        throw new AppError("Trust entity not found", 404, "NOT_FOUND");
      }
      const result = await recomputeEntitySnapshot(db, entity, new Date());
      sendSuccess(res, { entity, ...result }, "Trust score recomputed");
    },

    listSources: async (_req: Request, res: Response) => {
      const policies = await listSourcePoliciesService(db);
      sendSuccess(res, policies, "Source policies retrieved");
    },

    updateSource: async (req: Request, res: Response) => {
      const sourceId = String(req.params.sourceId ?? "").trim();
      if (!sourceId) {
        throw new AppError("sourceId is required", 400, "VALIDATION_ERROR");
      }
      const patch = updateSourcePolicySchema.parse(req.body);
      const updated = await updateSourcePolicyService(
        db,
        logger,
        sourceId,
        patch,
        req.user!.id,
        extractRequestContext(req),
      );
      sendSuccess(res, updated, "Source policy updated");
    },

    auditQueue: async (req: Request, res: Response) => {
      const rawLimit = Number(req.query.limit ?? 25);
      const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.trunc(rawLimit))) : 25;
      const items = await listAuditQueueService(db, limit);
      sendSuccess(res, items, "Audit queue retrieved");
    },

    labelReview: async (req: Request, res: Response) => {
      const reviewId = String(req.params.reviewId ?? "").trim();
      if (!reviewId) {
        throw new AppError("reviewId is required", 400, "VALIDATION_ERROR");
      }
      const input = calibrationLabelSchema.parse(req.body);
      const label = await labelCalibrationReviewService(
        db,
        logger,
        reviewId,
        input,
        req.user!.id,
        extractRequestContext(req),
      );
      sendSuccess(res, label, "Calibration label recorded", 201);
    },

    runCalibration: async (req: Request, res: Response) => {
      const options = calibrateRunSchema.parse(req.body ?? {});
      const report = await runCalibrationService(
        db,
        logger,
        options,
        req.user!.id,
        extractRequestContext(req),
      );
      sendSuccess(res, report, "Calibration completed");
    },
  };
}
