import {
    listAssets,
    getAsset,
    listAssetNetworks,
    listNetworks,
    listTradingPairs,
    getTradingPair,
    upsertAsset,
    upsertTradingPair,
    getMarketOrderBook,
    getRecentTrades,
    getCandles,
    getTicker,
} from "../services/marketService.js";
import { errorResponse, successResponse } from "../utils/response.js";

const notFound = (res, message) =>
    res.status(404).json({ success: false, message });

const candleIntervals = {
    "1m": 60,
    "5m": 5 * 60,
    "15m": 15 * 60,
    "1h": 60 * 60,
    "4h": 4 * 60 * 60,
    "1D": 24 * 60 * 60,
};

export const getAssets = async (req, res, next) => {
    try {
        const assets = await listAssets();
        return successResponse(res, 200, "Assets retrieved successfully", { assets });
    } catch (error) {
        next(error);
    }
};

export const getAssetDetails = async (req, res, next) => {
    try {
        const asset = await getAsset(req.params.identifier);
        if (!asset) return notFound(res, "Asset not found");
        return successResponse(res, 200, "Asset retrieved successfully", { asset });
    } catch (error) {
        next(error);
    }
};

export const getAssetNetworks = async (req, res, next) => {
    try {
        const networks = await listAssetNetworks(req.params.identifier);
        return successResponse(res, 200, "Asset networks retrieved successfully", { networks });
    } catch (error) {
        next(error);
    }
};

export const getNetworks = async (req, res, next) => {
    try {
        const networks = await listNetworks();
        return successResponse(res, 200, "Networks retrieved successfully", { networks });
    } catch (error) {
        next(error);
    }
};

export const getPairs = async (req, res, next) => {
    try {
        const pairs = await listTradingPairs();
        return successResponse(res, 200, "Trading pairs retrieved successfully", { pairs });
    } catch (error) {
        next(error);
    }
};

export const getPairDetails = async (req, res, next) => {
    try {
        const pair = await getTradingPair(req.params.symbol);
        if (!pair) return notFound(res, "Trading pair not found");
        return successResponse(res, 200, "Trading pair retrieved successfully", { pair });
    } catch (error) {
        next(error);
    }
};

export const createOrUpdateAsset = async (req, res, next) => {
    try {
        const asset = await upsertAsset(req.body, req.params.id);
        if (!asset) return notFound(res, "Asset not found");
        return successResponse(
            res,
            req.params.id ? 200 : 201,
            req.params.id ? "Asset updated successfully" : "Asset created successfully",
            { asset }
        );
    } catch (error) {
        next(error);
    }
};

export const createOrUpdatePair = async (req, res, next) => {
    try {
        const pair = await upsertTradingPair(req.body, req.params.id);
        if (!pair) return notFound(res, "Trading pair not found");
        return successResponse(
            res,
            req.params.id ? 200 : 201,
            req.params.id ? "Trading pair updated successfully" : "Trading pair created successfully",
            { pair }
        );
    } catch (error) {
        next(error);
    }
};

export const getOrderBook = async (req, res, next) => {
    try {
        const limit = Math.min(Number(req.query.limit) || 50, 200);
        const result = await getMarketOrderBook(req.params.symbol, limit);
        if (!result) return notFound(res, "Trading pair not found");
        return successResponse(res, 200, "Order book retrieved successfully", result);
    } catch (error) {
        next(error);
    }
};

export const getRecentPairTrades = async (req, res, next) => {
    try {
        const limit = Math.min(Number(req.query.limit) || 50, 200);
        const result = await getRecentTrades(req.params.symbol, limit);
        if (!result) return notFound(res, "Trading pair not found");
        return successResponse(res, 200, "Recent trades retrieved successfully", result);
    } catch (error) {
        next(error);
    }
};

export const getPairCandles = async (req, res, next) => {
    try {
        const interval = req.query.interval ?? "1h";
        const rawLimit = req.query.limit;
        const limit = rawLimit === undefined ? 500 : Number(rawLimit);

        if (typeof interval !== "string" || !Object.hasOwn(candleIntervals, interval)) {
            return errorResponse(res, 400, "Invalid candle interval");
        }
        if (
            (rawLimit !== undefined && typeof rawLimit !== "string")
            || !Number.isSafeInteger(limit)
            || limit < 1
            || limit > 500
        ) {
            return errorResponse(res, 400, "Candle limit must be an integer between 1 and 500");
        }

        const result = await getCandles(
            req.params.symbol,
            candleIntervals[interval],
            limit
        );
        if (!result) return notFound(res, "Trading pair not found");
        return successResponse(res, 200, "Candles retrieved successfully", {
            ...result,
            interval,
        });
    } catch (error) {
        next(error);
    }
};

export const getPairTicker = async (req, res, next) => {
    try {
        const result = await getTicker(req.params.symbol);
        if (!result) return notFound(res, "Trading pair not found");
        return successResponse(res, 200, "Ticker retrieved successfully", result);
    } catch (error) {
        next(error);
    }
};
