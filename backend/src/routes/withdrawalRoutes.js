import { Router } from "express";
import { z } from "zod";

import {
    authenticateToken,
    requireApprovedKyc,
} from "../middleware/authMiddleware.js";
import validate from "../middleware/validate.js";
import {
    requestWithdrawal,
    getWithdrawals,
} from "../controllers/withdrawalController.js";

const router = Router();

router.use(authenticateToken);

router.post(
    "/",
    requireApprovedKyc,
    validate(z.object({
        assetId: z.string().uuid(),
        amount: z.string().trim().min(1).max(100),
        idempotencyKey: z.string().trim().min(1).max(150),
    }).strict()),
    requestWithdrawal
);

router.get("/", requireApprovedKyc, getWithdrawals);

export default router;
