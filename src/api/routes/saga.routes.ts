import { sagaAccess } from "../middlewares/sagaAccess";
import { sagaPreview } from "../controllers/sagaPreview";
/**
 * Sagas roguelike mode API — Phase 1 data model & CRUD
 */

import { Router } from "express";
import authMiddleware from "../middlewares/auth.middleware";
import { requireAdmin } from "../middlewares/adminAuth.middleware";
import { moderateRateLimit } from "../middlewares/rateLimit.middleware";
import { blockDuringMaintenance } from "../middlewares/maintenance.middleware";
import { SagaController } from "../controllers/saga.controller";

const router = Router();
router.get("/preview", authMiddleware.protect, moderateRateLimit, sagaPreview);
router.post("/preview", authMiddleware.protect, moderateRateLimit, blockDuringMaintenance, sagaPreview);

// --- Seasons (read: authenticated; write: admin) ---
router.get(
  "/overview",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.getSeasonOverview
);

router.get(
  "/seasons/active",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.getActiveSeason
);

router.get(
  "/seasons",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.listSeasons
);

router.get(
  "/seasons/:seasonId",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.getSeason
);

router.post(
  "/seasons",
  authMiddleware.protect,
  sagaAccess,
  requireAdmin,
  moderateRateLimit,
  SagaController.createSeason
);

router.put(
  "/seasons/:seasonId",
  authMiddleware.protect,
  sagaAccess,
  requireAdmin,
  moderateRateLimit,
  SagaController.updateSeason
);

router.delete(
  "/seasons/:seasonId",
  authMiddleware.protect,
  sagaAccess,
  requireAdmin,
  moderateRateLimit,
  SagaController.deleteSeason
);

// --- Runs ---
router.get(
  "/runs/current",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.getCurrentRun
);

router.get(
  "/runs",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.listRuns
);

router.get(
  "/runs/:runId/map",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.getMap
);

router.post(
  "/runs/:runId/map/select",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.selectMapNode
);

router.post(
  "/runs/:runId/map/complete",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.completeMapNode
);

router.post(
  "/runs/:runId/battle/start",
  authMiddleware.protect,
  sagaAccess,
  blockDuringMaintenance,
  moderateRateLimit,
  SagaController.startBattle
);

router.get(
  "/shop",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.getShop
);

router.post(
  "/shop/purchase",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.purchaseShopItem
);

router.get(
  "/currency",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.getSeasonCurrency
);

router.get(
  "/runs/:runId/rewards",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.getRewardStatus
);

router.post(
  "/runs/:runId/rewards/card",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.claimCardReward
);

router.post(
  "/runs/:runId/rewards/battle",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.claimBattleReward
);

router.post(
  "/runs/:runId/restart",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.restartRun
);

router.get(
  "/runs/:runId/roster",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.getRoster
);

router.post(
  "/runs/:runId/deck/swap",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.swapDeckCards
);

router.post(
  "/random-battle/start",
  authMiddleware.protect,
  sagaAccess,
  blockDuringMaintenance,
  moderateRateLimit,
  SagaController.startRandomBattle
);

router.get(
  "/runs/:runId",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.getRun
);

router.post(
  "/runs",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.createRun
);

router.put(
  "/runs/:runId",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.updateRun
);

router.post(
  "/runs/:runId/abandon",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.abandonRun
);

router.delete(
  "/runs/:runId",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.deleteRun
);

// --- Deck & collection (nested under run) ---
router.get(
  "/runs/:runId/deck",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.getDeck
);

router.get(
  "/runs/:runId/collection",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.getCollection
);

// --- Cards ---
router.get(
  "/runs/:runId/cards",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.listCards
);

router.post(
  "/runs/:runId/cards",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.createCard
);

router.put(
  "/cards/:sagaCardId",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.updateCard
);

router.delete(
  "/cards/:sagaCardId",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.deleteCard
);

// --- Draft (GDD Section 2) ---
router.post(
  "/draft/start",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.startDraft
);

router.get(
  "/draft/:runId/status",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.getDraftStatus
);

router.post(
  "/draft/:runId/legendary",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.selectLegendary
);

router.get(
  "/draft/:runId/pick-options",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.getPickOptions
);

router.post(
  "/draft/:runId/pick",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.selectPick
);

router.post(
  "/draft/:runId/finalize",
  authMiddleware.protect,
  sagaAccess,
  moderateRateLimit,
  SagaController.finalizeDraft
);

export default router;
