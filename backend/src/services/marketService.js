import pool from "../config/db.js";

export const listAssets = async () => {
    const result = await pool.query(
        `
        SELECT
            id, symbol, name, "assetType", decimals,
            "isActive", "createdAt", "updatedAt"
        FROM "Asset"
        ORDER BY symbol
        `
    );
    return result.rows;
};

export const getAsset = async (identifier) => {
    const result = await pool.query(
        `
        SELECT
            id, symbol, name, "assetType", decimals,
            "isActive", "createdAt", "updatedAt"
        FROM "Asset"
        WHERE id::text = $1 OR lower(symbol) = lower($1)
        `,
        [identifier]
    );
    return result.rows[0] || null;
};

export const getMarketOrderBook = async (identifier, limit = 50) => {
    const pair = await getTradingPair(identifier);
    if (!pair) return null;

    const [bids, asks] = await Promise.all([
        pool.query(
            `
            SELECT price,
                   SUM(quantity - "filledQuantity") AS quantity,
                   COUNT(*) AS orders
            FROM "Order"
            WHERE "tradingPairId" = $1
              AND side = 'BUY'
              AND status IN ('OPEN', 'PARTIALLY_FILLED')
            GROUP BY price
            ORDER BY price DESC
            LIMIT $2
            `,
            [pair.id, limit]
        ),
        pool.query(
            `
            SELECT price,
                   SUM(quantity - "filledQuantity") AS quantity,
                   COUNT(*) AS orders
            FROM "Order"
            WHERE "tradingPairId" = $1
              AND side = 'SELL'
              AND status IN ('OPEN', 'PARTIALLY_FILLED')
            GROUP BY price
            ORDER BY price ASC
            LIMIT $2
            `,
            [pair.id, limit]
        ),
    ]);

    return { pair, bids: bids.rows, asks: asks.rows };
};

export const getRecentTrades = async (identifier, limit = 50) => {
    const pair = await getTradingPair(identifier);
    if (!pair) return null;

    const result = await pool.query(
        `
        SELECT id, price, quantity, "buyerFee", "sellerFee", "executedAt"
        FROM "Trade"
        WHERE "tradingPairId" = $1
        ORDER BY "executedAt" DESC, id DESC
        LIMIT $2
        `,
        [pair.id, limit]
    );
    return { pair, trades: result.rows };
};

export const getCandles = async (identifier, intervalSeconds, limit = 500) => {
    const pair = await getTradingPair(identifier);
    if (!pair) return null;

    const result = await pool.query(
        `
        WITH bucketed_trades AS (
            SELECT
                floor(EXTRACT(EPOCH FROM "executedAt") / $2::integer)::bigint
                    * $2::integer AS "bucketTime",
                id,
                price,
                quantity,
                "executedAt"
            FROM "Trade"
            WHERE "tradingPairId" = $1
              AND "executedAt" >= CURRENT_TIMESTAMP
                    - ($2::integer * $3::integer) * INTERVAL '1 second'
        ),
        candles AS (
            SELECT
                "bucketTime" AS time,
                (ARRAY_AGG(price ORDER BY "executedAt" ASC, id ASC))[1] AS open,
                MAX(price) AS high,
                MIN(price) AS low,
                (ARRAY_AGG(price ORDER BY "executedAt" DESC, id DESC))[1] AS close,
                SUM(quantity) AS volume,
                COUNT(*)::integer AS "tradeCount"
            FROM bucketed_trades
            GROUP BY "bucketTime"
            ORDER BY "bucketTime" DESC
            LIMIT $3
        )
        SELECT time, open, high, low, close, volume, "tradeCount"
        FROM candles
        ORDER BY time ASC
        `,
        [pair.id, intervalSeconds, limit]
    );

    return { pair, candles: result.rows };
};

export const getTicker = async (identifier) => {
    const pair = await getTradingPair(identifier);
    if (!pair) return null;

    const result = await pool.query(
        `
        SELECT
            COALESCE(MAX(price) FILTER (
                WHERE "executedAt" >= CURRENT_TIMESTAMP - INTERVAL '24 hours'
            ), 0) AS "high24h",
            COALESCE(MIN(price) FILTER (
                WHERE "executedAt" >= CURRENT_TIMESTAMP - INTERVAL '24 hours'
            ), 0) AS "low24h",
            COALESCE(SUM(quantity) FILTER (
                WHERE "executedAt" >= CURRENT_TIMESTAMP - INTERVAL '24 hours'
            ), 0) AS "volume24h",
            (
                SELECT price
                FROM "Trade"
                WHERE "tradingPairId" = $1
                ORDER BY "executedAt" DESC, id DESC
                LIMIT 1
            ) AS "lastPrice"
        FROM "Trade"
        WHERE "tradingPairId" = $1
        `,
        [pair.id]
    );
    return { pair, ticker: result.rows[0] };
};

export const upsertAsset = async (data, assetId = null) => {
    if (assetId) {
        const result = await pool.query(
            `
            UPDATE "Asset"
            SET symbol = $1,
                name = $2,
                "assetType" = $3,
                decimals = $4,
                "isActive" = $5,
                "updatedAt" = CURRENT_TIMESTAMP
            WHERE id = $6
            RETURNING *
            `,
            [
                data.symbol,
                data.name,
                data.assetType || "CRYPTO",
                data.decimals,
                data.isActive,
                assetId,
            ]
        );
        return result.rows[0] || null;
    }

    const result = await pool.query(
        `
        INSERT INTO "Asset" (
            symbol, name, "assetType", decimals, "isActive"
        )
        VALUES ($1, $2, $3, $4, $5)
        RETURNING *
        `,
        [
            data.symbol,
            data.name,
            data.assetType || "CRYPTO",
            data.decimals ?? 8,
            data.isActive ?? true,
        ]
    );
    return result.rows[0];
};

export const upsertTradingPair = async (data, pairId = null) => {
    const values = [
        data.symbol,
        data.baseAssetId,
        data.quoteAssetId,
        data.pricePrecision ?? 8,
        data.quantityPrecision ?? 8,
        data.minimumOrderQuantity ?? "0",
        data.minimumOrderValue ?? "0",
        data.isActive ?? true,
    ];

    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        await client.query(
            `SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`,
            ["trading-pair-write", "global"]
        );

        const duplicate = await client.query(
            `
            SELECT id
            FROM "TradingPair"
            WHERE (
                lower(symbol) = lower($1)
                OR ("baseAssetId" = $2 AND "quoteAssetId" = $3)
            )
              AND ($4::uuid IS NULL OR id <> $4)
            LIMIT 1
            FOR UPDATE
            `,
            [data.symbol, data.baseAssetId, data.quoteAssetId, pairId ?? null]
        );
        if (duplicate.rowCount > 0) {
            const error = new Error("A trading pair with this symbol or asset combination already exists");
            error.statusCode = 409;
            throw error;
        }

        let result;
        if (pairId) {
            result = await client.query(
                `
                UPDATE "TradingPair"
                SET symbol = $1,
                    "baseAssetId" = $2,
                    "quoteAssetId" = $3,
                    "pricePrecision" = $4,
                    "quantityPrecision" = $5,
                    "minimumOrderQuantity" = $6,
                    "minimumOrderValue" = $7,
                    "isActive" = $8,
                    "updatedAt" = CURRENT_TIMESTAMP
                WHERE id = $9
                RETURNING *
                `,
                [...values, pairId]
            );
        } else {
            result = await client.query(
                `
                INSERT INTO "TradingPair" (
                    symbol,
                    "baseAssetId",
                    "quoteAssetId",
                    "pricePrecision",
                    "quantityPrecision",
                    "minimumOrderQuantity",
                    "minimumOrderValue",
                    "isActive"
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                RETURNING *
                `,
                values
            );
        }

        await client.query("COMMIT");
        return result.rows[0] || null;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
};

export const listAssetNetworks = async (assetIdentifier) => {
    const result = await pool.query(
        `
        SELECT
            an.id,
            an."assetId",
            an."networkId",
            n.name AS "networkName",
            n."networkCode",
            n."chainId",
            n."nativeAssetSymbol",
            n."isActive" AS "networkActive",
            an."depositEnabled",
            an."withdrawalEnabled",
            an."minimumDeposit",
            an."minimumWithdrawal",
            an."withdrawalFee",
            an."requiredConfirmations"
        FROM "AssetNetwork" an
        JOIN "Asset" a ON a.id = an."assetId"
        JOIN "Network" n ON n.id = an."networkId"
        WHERE an."assetId"::text = $1 OR lower(a.symbol) = lower($1)
        ORDER BY n."networkCode"
        `,
        [assetIdentifier]
    );
    return result.rows;
};

export const listNetworks = async () => {
    const result = await pool.query(
        `
        SELECT
            id, name, "networkCode", "chainId",
            "nativeAssetSymbol", "isActive", "createdAt", "updatedAt"
        FROM "Network"
        ORDER BY "networkCode"
        `
    );
    return result.rows;
};

export const listTradingPairs = async () => {
    const result = await pool.query(
        `
        SELECT
            tp.id,
            tp.symbol,
            tp."baseAssetId",
            base.symbol AS "baseSymbol",
            tp."quoteAssetId",
            quote.symbol AS "quoteSymbol",
            tp."pricePrecision",
            tp."quantityPrecision",
            tp."minimumOrderQuantity",
            tp."minimumOrderValue",
            tp."isActive"
        FROM "TradingPair" tp
        JOIN "Asset" base ON base.id = tp."baseAssetId"
        JOIN "Asset" quote ON quote.id = tp."quoteAssetId"
        ORDER BY tp.symbol
        `
    );
    return result.rows;
};

export const getTradingPair = async (identifier) => {
    const result = await pool.query(
        `
        SELECT
            tp.id,
            tp.symbol,
            tp."baseAssetId",
            base.symbol AS "baseSymbol",
            tp."quoteAssetId",
            quote.symbol AS "quoteSymbol",
            tp."pricePrecision",
            tp."quantityPrecision",
            tp."minimumOrderQuantity",
            tp."minimumOrderValue",
            tp."isActive",
            tp."createdAt",
            tp."updatedAt"
        FROM "TradingPair" tp
        JOIN "Asset" base ON base.id = tp."baseAssetId"
        JOIN "Asset" quote ON quote.id = tp."quoteAssetId"
        WHERE tp.id::text = $1 OR lower(tp.symbol) = lower($1)
        `,
        [identifier]
    );
    return result.rows[0] || null;
};
