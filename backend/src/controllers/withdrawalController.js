import {
    createWithdrawal,
    listUserWithdrawals,
} from "../services/withdrawalService.js";
import { successResponse } from "../utils/response.js";

export const requestWithdrawal = async (req, res, next) => {
    try {
        const result = await createWithdrawal(req.user.id, req.body);
        return successResponse(
            res,
            result.duplicate ? 200 : 201,
            result.duplicate
                ? "Simulated withdrawal already completed"
                : "Simulated withdrawal completed",
            { withdrawal: result.withdrawal, demo: true }
        );
    } catch (error) {
        next(error);
    }
};

export const getWithdrawals = async (req, res, next) => {
    try {
        const withdrawals = await listUserWithdrawals(req.user.id);
        return successResponse(res, 200, "Withdrawals retrieved successfully", { withdrawals });
    } catch (error) {
        next(error);
    }
};
