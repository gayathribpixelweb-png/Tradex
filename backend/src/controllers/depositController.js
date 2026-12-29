import {
    createDeposit,
    listUserDeposits,
} from "../services/depositService.js";
import { successResponse } from "../utils/response.js";

export const requestDeposit = async (req, res, next) => {
    try {
        const result = await createDeposit(req.user.id, req.body);
        return successResponse(
            res,
            result.duplicate ? 200 : 201,
            result.duplicate
                ? "Simulated deposit already completed"
                : "Simulated deposit completed",
            { deposit: result.deposit, demo: true }
        );
    } catch (error) {
        next(error);
    }
};

export const getDeposits = async (req, res, next) => {
    try {
        const deposits = await listUserDeposits(req.user.id);
        return successResponse(res, 200, "Deposits retrieved successfully", { deposits });
    } catch (error) {
        next(error);
    }
};
