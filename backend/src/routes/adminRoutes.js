import { Router } from "express";
import { z } from "zod";

import { authenticateToken, authorizeRoles } from "../middleware/authMiddleware.js";
import validate from "../middleware/validate.js";
import {
    listUsers,
    updateUserStatus,
    listAuditLogs,
} from "../services/adminService.js";
import { listAdminDeposits } from "../services/depositService.js";
import { listAdminWithdrawals } from "../services/withdrawalService.js";
import {
    listAssetNetworkMappings,
    upsertAssetNetworkMapping,
    createAssetSimulationNetwork,
} from "../services/assetNetworkService.js";
import { successResponse } from "../utils/response.js";

const router = Router();

router.use(authenticateToken, authorizeRoles("SUPER_ADMIN"));

const getPagination = (query) => {
    const requestedLimit = Number(query.limit);
    const requestedOffset = Number(query.offset);
    return {
        limit: Number.isInteger(requestedLimit) && requestedLimit > 0
            ? Math.min(requestedLimit, 500)
            : 50,
        offset: Number.isInteger(requestedOffset) && requestedOffset >= 0
            ? requestedOffset
            : 0,
    };
};

const decimalConfig = z.string()
    .regex(/^\d+(?:\.\d{1,18})?$/, "Enter a non-negative decimal with up to 18 decimal places")
    .refine((value) => value.split(".")[0].length <= 18, "Value exceeds the supported range");

const assetNetworkSchema = z.object({
    assetId: z.string().uuid(),
    networkId: z.string().uuid(),
    depositEnabled: z.boolean(),
    withdrawalEnabled: z.boolean(),
    minimumDeposit: decimalConfig,
    minimumWithdrawal: decimalConfig,
    withdrawalFee: decimalConfig,
    requiredConfirmations: z.number().int().min(0).max(100000),
}).strict();

router.get("/asset-networks", async (req, res, next) => {
    try {
        const mappings = await listAssetNetworkMappings();
        return successResponse(res, 200, "Asset network mappings retrieved successfully", {
            mappings,
        });
    } catch (error) {
        next(error);
    }
});

router.post("/asset-networks", validate(assetNetworkSchema), async (req, res, next) => {
    try {
        const mapping = await upsertAssetNetworkMapping(req.user.id, req.body);
        return successResponse(res, 200, "Asset network mapping saved successfully", {
            mapping,
        });
    } catch (error) {
        next(error);
    }
});

router.post(
    "/asset-networks/simulation",
    validate(z.object({ assetId: z.string().uuid() }).strict()),
    async (req, res, next) => {
        try {
            const result = await createAssetSimulationNetwork(req.user.id, req.body.assetId);
            return successResponse(
                res,
                result.duplicate ? 200 : 201,
                result.duplicate
                    ? "Simulation network mapping already exists"
                    : "Simulation network and asset mapping created successfully",
                result
            );
        } catch (error) {
            next(error);
        }
    }
);

router.get("/deposits", async (req, res, next) => {
    try {
        const { limit, offset } = getPagination(req.query);
        const result = await listAdminDeposits(limit, offset);
        return successResponse(res, 200, "Deposits retrieved successfully", {
            ...result,
            limit,
            offset,
        });
    } catch (error) {
        next(error);
    }
});

router.get("/withdrawals", async (req, res, next) => {
    try {
        const { limit, offset } = getPagination(req.query);
        const result = await listAdminWithdrawals(limit, offset);
        return successResponse(res, 200, "Withdrawals retrieved successfully", {
            ...result,
            limit,
            offset,
        });
    } catch (error) {
        next(error);
    }
});

router.get("/users", async (req, res, next) => {
    try {
        const limit = Math.min(Number(req.query.limit) || 100, 500);
        const offset = Math.max(Number(req.query.offset) || 0, 0);
        const users = await listUsers(limit, offset);
        return successResponse(res, 200, "Users retrieved successfully", { users });
    } catch (error) {
        next(error);
    }
});

router.patch(
    "/users/:id/status",
    validate(z.object({
        status: z.enum([
            "PENDING_VERIFICATION",
            "ACTIVE",
            "SUSPENDED",
            "BANNED",
        ]),
    }).strict()),
    async (req, res, next) => {
        try {
            const user = await updateUserStatus(
                req.user.id,
                req.params.id,
                req.body.status
            );
            return successResponse(res, 200, "User status updated successfully", { user });
        } catch (error) {
            next(error);
        }
    }
);

router.get("/audit-logs", async (req, res, next) => {
    try {
        const limit = Math.min(Number(req.query.limit) || 100, 500);
        const offset = Math.max(Number(req.query.offset) || 0, 0);
        const logs = await listAuditLogs(limit, offset);
        return successResponse(res, 200, "Audit logs retrieved successfully", { logs });
    } catch (error) {
        next(error);
    }
});

export default router;
