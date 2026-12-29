import { Router } from "express";
import { z } from "zod";
import Decimal from "decimal.js";
import { authenticateToken, authorizeRoles } from "../middleware/authMiddleware.js";
import validate from "../middleware/validate.js";

import {
    getAssets,
    getAssetDetails,
    getAssetNetworks,
    getNetworks,
    getPairs,
    getPairDetails,
    createOrUpdateAsset,
    createOrUpdatePair,
    getOrderBook,
    getRecentPairTrades,
    getPairCandles,
    getPairTicker,
} from "../controllers/marketController.js";

const router = Router();

router.get("/assets", getAssets);
router.get("/assets/:identifier", getAssetDetails);
router.get("/assets/:identifier/networks", getAssetNetworks);
router.get("/networks", getNetworks);
router.get("/pairs", getPairs);
router.get("/pairs/:symbol", getPairDetails);
router.get("/pairs/:symbol/orderbook", getOrderBook);
router.get("/pairs/:symbol/trades", getRecentPairTrades);
router.get("/pairs/:symbol/candles", getPairCandles);
router.get("/pairs/:symbol/ticker", getPairTicker);

const assetSchema = z.object({
    symbol: z.string().trim().min(1).max(20),
    name: z.string().trim().min(1).max(100),
    assetType: z.string().trim().min(1).max(20).optional(),
    decimals: z.number().int().min(0).max(30).optional(),
    isActive: z.boolean().optional(),
}).strict();

const positiveDecimal = z.union([
    z.string().trim().min(1),
    z.number().finite(),
]).refine((value) => {
    try {
        const decimal = new Decimal(String(value));
        return decimal.isFinite() && decimal.gt(0);
    } catch {
        return false;
    }
}, "Value must be greater than zero");

const pairSchema = z.object({
    symbol: z.string().trim().min(1).max(40),
    baseAssetId: z.string().uuid(),
    quoteAssetId: z.string().uuid(),
    pricePrecision: z.number().int().min(0).max(30).optional(),
    quantityPrecision: z.number().int().min(0).max(30).optional(),
    minimumOrderQuantity: positiveDecimal.optional(),
    minimumOrderValue: positiveDecimal.optional(),
    isActive: z.boolean().optional(),
}).strict().refine(
    (pair) => pair.baseAssetId !== pair.quoteAssetId,
    { message: "Base and quote assets must be different", path: ["quoteAssetId"] }
);

router.post(
    "/admin/assets",
    authenticateToken,
    authorizeRoles("SUPER_ADMIN"),
    validate(assetSchema),
    createOrUpdateAsset
);

router.patch(
    "/admin/assets/:id",
    authenticateToken,
    authorizeRoles("SUPER_ADMIN"),
    validate(assetSchema),
    createOrUpdateAsset
);

router.post(
    "/admin/pairs",
    authenticateToken,
    authorizeRoles("SUPER_ADMIN"),
    validate(pairSchema),
    createOrUpdatePair
);

router.patch(
    "/admin/pairs/:id",
    authenticateToken,
    authorizeRoles("SUPER_ADMIN"),
    validate(pairSchema),
    createOrUpdatePair
);

export default router;
