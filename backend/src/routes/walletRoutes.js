import { Router } from "express";

import {
    authenticateToken,
    requireApprovedKyc,
} from "../middleware/authMiddleware.js";
import {
    getWallets,
    getWallet,
    getTransactions,
} from "../controllers/walletController.js";

const router = Router();

router.use(authenticateToken, requireApprovedKyc);
router.get("/", getWallets);
router.get("/:id", getWallet);
router.get("/:id/transactions", getTransactions);

export default router;
