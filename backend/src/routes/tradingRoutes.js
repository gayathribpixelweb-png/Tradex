import { Router } from "express";
import { z } from "zod";

import {
    authenticateToken,
    requireApprovedKyc,
} from "../middleware/authMiddleware.js";
import validate from "../middleware/validate.js";
import {
    placeOrder,
    listOrders,
    cancelUserOrder,
    getTrades,
} from "../controllers/tradingController.js";

const router = Router();
router.use(authenticateToken, requireApprovedKyc);

router.post(
    "/orders",
    validate(z.object({
        tradingPairId: z.string().uuid(),
        side: z.enum(["BUY", "SELL"]),
        orderType: z.enum(["LIMIT", "MARKET"]),
        price: z.union([z.string(), z.number()]).optional(),
        quantity: z.union([z.string(), z.number()]),
        idempotencyKey: z.string().trim().min(1).max(150),
    }).strict()),
    placeOrder
);

router.get("/orders", listOrders);
router.post("/orders/:id/cancel", cancelUserOrder);
router.get("/trades", getTrades);

export default router;
