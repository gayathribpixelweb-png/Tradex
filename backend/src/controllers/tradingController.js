import {
    createOrder,
    getOrders,
    cancelOrder,
} from "../services/tradingService.js";
import { successResponse } from "../utils/response.js";
import pool from "../config/db.js";

export const placeOrder = async (req, res, next) => {
    try {
        const order = await createOrder(req.user.id, req.body);
        return successResponse(res, 201, "Order submitted successfully", { order });
    } catch (error) {
        next(error);
    }
};

export const listOrders = async (req, res, next) => {
    try {
        const open = req.query.open === "true";
        const status = open ? null : req.query.status;
        let orders;
        if (open) {
            const result = await pool.query(
                `
                SELECT o.*, tp.symbol
                FROM "Order" o
                JOIN "TradingPair" tp ON tp.id = o."tradingPairId"
                WHERE o."userId" = $1
                  AND o.status IN ('PENDING', 'OPEN', 'PARTIALLY_FILLED')
                ORDER BY o."createdAt" DESC
                `,
                [req.user.id]
            );
            orders = result.rows;
        } else {
            orders = await getOrders(req.user.id, status);
        }
        return successResponse(res, 200, "Orders retrieved successfully", { orders });
    } catch (error) {
        next(error);
    }
};

export const cancelUserOrder = async (req, res, next) => {
    try {
        const order = await cancelOrder(req.user.id, req.params.id);
        return successResponse(res, 200, "Order cancelled successfully", { order });
    } catch (error) {
        next(error);
    }
};

export const getTrades = async (req, res, next) => {
    try {
        const pairClause = req.query.pairId ? `AND t."tradingPairId" = $2` : "";
        const values = req.query.pairId ? [req.user.id, req.query.pairId] : [req.user.id];
        const result = await pool.query(
            `
            SELECT t.*
            FROM "Trade" t
            JOIN "Order" bo ON bo.id = t."buyOrderId"
            JOIN "Order" so ON so.id = t."sellOrderId"
            WHERE (bo."userId" = $1 OR so."userId" = $1)
              ${pairClause}
            ORDER BY t."executedAt" DESC, t.id DESC
            LIMIT 200
            `,
            values
        );
        return successResponse(res, 200, "Trade history retrieved successfully", {
            trades: result.rows,
        });
    } catch (error) {
        next(error);
    }
};
