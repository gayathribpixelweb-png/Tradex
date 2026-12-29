import {
    listUserWallets,
    getUserWallet,
    getWalletTransactions,
} from "../services/walletService.js";
import { successResponse } from "../utils/response.js";

export const getWallets = async (req, res, next) => {
    try {
        const wallets = await listUserWallets(req.user.id);
        return successResponse(res, 200, "Wallets retrieved successfully", { wallets });
    } catch (error) {
        next(error);
    }
};

export const getWallet = async (req, res, next) => {
    try {
        const wallet = await getUserWallet(req.user.id, req.params.id);
        if (!wallet) {
            return res.status(404).json({ success: false, message: "Wallet not found" });
        }
        return successResponse(res, 200, "Wallet retrieved successfully", { wallet });
    } catch (error) {
        next(error);
    }
};

export const getTransactions = async (req, res, next) => {
    try {
        const limit = Math.min(Number(req.query.limit) || 50, 200);
        const offset = Math.max(Number(req.query.offset) || 0, 0);
        const transactions = await getWalletTransactions(
            req.user.id,
            req.params.id,
            limit,
            offset
        );
        if (transactions === null) {
            return res.status(404).json({ success: false, message: "Wallet not found" });
        }
        return successResponse(res, 200, "Transactions retrieved successfully", {
            transactions,
        });
    } catch (error) {
        next(error);
    }
};
