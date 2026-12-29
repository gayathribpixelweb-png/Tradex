import Decimal from "decimal.js";
import pool from "../config/db.js";
import {
    addLedgerTransaction,
    addLedgerEntry,
    assertLedgerBalances,
} from "./ledgerService.js";
import { emitTradingUpdate } from "../socket.js";

const decimal = (value) => new Decimal(String(value));

const decimalPlaces = (value) => {
    const decimalValue = decimal(value);
    if (!decimalValue.isFinite()) return -1;
    const fixed = decimalValue.abs().toFixed();
    return Math.max(0, (fixed.split(".")[1] || "").length);
};

const validatePrecision = (value, precision, fieldName) => {
    if (decimalPlaces(value) > precision) {
        const error = new Error(`${fieldName} supports at most ${precision} decimal places`);
        error.statusCode = 400;
        throw error;
    }
};

const getMarketBuyReserve = async (client, pairId, quantity, userId) => {
    const makers = await client.query(
        `
        SELECT o.price, (o.quantity - o."filledQuantity") AS quantity
        FROM "Order" o
        WHERE o."tradingPairId" = $1
          AND o.side = 'SELL'
          AND o."orderType" = 'LIMIT'
          AND o."userId" <> $2
          AND o.status IN ('OPEN', 'PARTIALLY_FILLED', 'PENDING')
        ORDER BY o.price ASC
        FOR UPDATE OF o
        `,
        [pairId, userId]
    );

    let remaining = quantity;
    let reserve = new Decimal(0);
    for (const maker of makers.rows) {
        if (remaining.lte(0)) break;
        const available = decimal(maker.quantity);
        const fill = Decimal.min(remaining, available);
        reserve = reserve.plus(fill.times(decimal(maker.price)));
        remaining = remaining.minus(fill);
    }
    return reserve;
};

const getMarketBuyReservedRemainder = async (client, orderId, walletId) => {
    const walletFilter = walletId == null ? "" : `AND le."walletId" = $3`;
    const reservationValues = walletId == null
        ? [orderId, `order-reserve:${orderId}`]
        : [orderId, `order-reserve:${orderId}`, walletId];
    const reservationResult = await client.query(
        `
        SELECT le.amount
        FROM "LedgerEntry" le
        JOIN "LedgerTransaction" lt
          ON lt.id = le."transactionId"
        WHERE lt."referenceId" = $1
          AND lt."referenceType" = 'Order'
          AND lt."idempotencyKey" = $2
          AND le."entryType" = 'DEBIT'
          ${walletFilter}
        LIMIT 1
        `,
        reservationValues
    );
    if (reservationResult.rowCount === 0) {
        throw new Error("Market buy reservation ledger entry is missing");
    }

    const spentResult = await client.query(
        `
        SELECT COALESCE(SUM(price * quantity), 0) AS amount
        FROM "Trade"
        WHERE "buyOrderId" = $1
        `,
        [orderId]
    );
    const reservedAmount = decimal(reservationResult.rows[0].amount);
    const spentAmount = decimal(spentResult.rows[0].amount);
    if (spentAmount.gt(reservedAmount)) {
        throw new Error("Market buy spent more than its reserved balance");
    }
    return reservedAmount.minus(spentAmount);
};

export const createOrder = async (userId, data) => {
    if (
        typeof data.idempotencyKey !== "string" ||
        !data.idempotencyKey.trim() ||
        data.idempotencyKey.trim().length > 150
    ) {
        const error = new Error("A valid idempotency key is required");
        error.statusCode = 400;
        throw error;
    }
    const idempotencyKey = data.idempotencyKey.trim();
    const client = await pool.connect();
    let releaseError = null;
    let orderId;
    try {
        await client.query("BEGIN");

        const pairResult = await client.query(
            `
            SELECT *
            FROM "TradingPair"
            WHERE id = $1
              AND "isActive" = TRUE
            FOR SHARE
            `,
            [data.tradingPairId]
        );
        if (pairResult.rowCount === 0) {
            const error = new Error("Trading pair is unavailable");
            error.statusCode = 404;
            throw error;
        }

        const pair = pairResult.rows[0];
        if (data.side !== "BUY" && data.side !== "SELL") {
            const error = new Error("Order side must be BUY or SELL");
            error.statusCode = 400;
            throw error;
        }
        if (data.orderType === "LIMIT" && data.price == null) {
            const error = new Error("Price is required for limit orders");
            error.statusCode = 400;
            throw error;
        }
        if (data.orderType !== "LIMIT" && data.orderType !== "MARKET") {
            const error = new Error("Only LIMIT and MARKET orders are supported");
            error.statusCode = 400;
            throw error;
        }

        const quantity = decimal(data.quantity);
        const price = data.price == null ? null : decimal(data.price);
        if (!quantity.isFinite() || quantity.lte(0)) {
            const error = new Error("Quantity must be a positive number");
            error.statusCode = 400;
            throw error;
        }
        if (price && (!price.isFinite() || price.lte(0))) {
            const error = new Error("Price must be a positive number");
            error.statusCode = 400;
            throw error;
        }
        validatePrecision(quantity, Number(pair.quantityPrecision), "Quantity");
        if (price) {
            validatePrecision(price, Number(pair.pricePrecision), "Price");
        }
        if (quantity.lt(decimal(pair.minimumOrderQuantity))) {
            const error = new Error(
                `Minimum order quantity is ${pair.minimumOrderQuantity}`
            );
            error.statusCode = 400;
            throw error;
        }
        if (quantity.gt(10)) {
            const error = new Error("Maximum order quantity is 10");
            error.statusCode = 400;
            throw error;
        }

        await client.query(
            `SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`,
            ["order-create", `${userId}:${idempotencyKey}`]
        );
        const existing = await client.query(
            `
            SELECT *
            FROM "Order"
            WHERE "userId" = $1
              AND "idempotencyKey" = $2
            `,
            [userId, idempotencyKey]
        );
        if (existing.rowCount > 0) {
            const original = existing.rows[0];
            const payloadMatches =
                String(original.tradingPairId) === String(pair.id) &&
                original.side === data.side &&
                original.orderType === data.orderType &&
                decimal(original.quantity).eq(quantity) &&
                (
                    data.orderType === "MARKET"
                        ? original.price == null
                        : decimal(original.price).eq(price)
                );
            if (!payloadMatches) {
                const error = new Error("Idempotency key was already used with a different order");
                error.statusCode = 409;
                throw error;
            }
            await client.query("ROLLBACK");
            return original;
        }

        let reservedAssetId;
        let reservedAmount;
        if (data.side === "BUY") {
            reservedAssetId = pair.quoteAssetId;
            const reservePrice =
                data.orderType === "LIMIT"
                    ? price
                    : await getMarketBuyReserve(client, pair.id, quantity, userId);
            if (data.orderType === "MARKET" && reservePrice.lte(0)) {
                const error = new Error("No market liquidity is available");
                error.statusCode = 400;
                throw error;
            }
            reservedAmount = data.orderType === "LIMIT"
                ? quantity.times(reservePrice)
                : reservePrice;
            if (
                data.orderType === "LIMIT" &&
                reservedAmount.lt(decimal(pair.minimumOrderValue))
            ) {
                const error = new Error(
                    `Minimum order value is ${pair.minimumOrderValue}`
                );
                error.statusCode = 400;
                throw error;
            }
        } else {
            reservedAssetId = pair.baseAssetId;
            reservedAmount = quantity;
        }

        const walletResult = await client.query(
            `
            SELECT id, "availableBalance", "lockedBalance"
            FROM "Wallet"
            WHERE "userId" = $1 AND "assetId" = $2
            FOR UPDATE
            `,
            [userId, reservedAssetId]
        );
        if (walletResult.rowCount === 0) {
            const error = new Error("Required wallet not found");
            error.statusCode = 404;
            throw error;
        }

        const wallet = walletResult.rows[0];
        if (decimal(wallet.availableBalance).lt(reservedAmount)) {
            const error = new Error("Insufficient available balance");
            error.statusCode = 400;
            throw error;
        }

        const availableAfter = decimal(wallet.availableBalance)
            .minus(reservedAmount)
            .toFixed();
        const lockedAfter = decimal(wallet.lockedBalance)
            .plus(reservedAmount)
            .toFixed();

        const reserveResult = await client.query(
            `
            UPDATE "Wallet"
            SET "availableBalance" = $1,
                "lockedBalance" = $2,
                "updatedAt" = CURRENT_TIMESTAMP
            WHERE id = $3
              AND "availableBalance" >= $4
            `,
            [availableAfter, lockedAfter, wallet.id, reservedAmount.toFixed()]
        );
        if (reserveResult.rowCount === 0) {
            const error = new Error("Insufficient available balance");
            error.statusCode = 400;
            throw error;
        }

        const orderResult = await client.query(
            `
            INSERT INTO "Order" (
                "userId",
                "tradingPairId",
                side,
                "orderType",
                status,
                price,
                quantity,
                "filledQuantity",
                "fee",
                "idempotencyKey"
            )
            VALUES (
                $1, $2, $3, $4,
                'PENDING', $5, $6, 0, 0, $7
            )
            RETURNING *
            `,
            [
                userId,
                pair.id,
                data.side,
                data.orderType,
                data.orderType === "LIMIT" ? price.toFixed() : null,
                quantity.toFixed(),
                idempotencyKey,
            ]
        );

        const ledgerId = await addLedgerTransaction(client, {
            type: "TRADE",
            referenceId: orderResult.rows[0].id,
            referenceType: "Order",
            idempotencyKey: `order-reserve:${orderResult.rows[0].id}`,
            description: "Order balance reserved",
        });
        await addLedgerEntry(client, {
            transactionId: ledgerId,
            walletId: wallet.id,
            entryType: "DEBIT",
            amount: reservedAmount.toFixed(),
            balanceAfter: availableAfter,
        });
        await addLedgerEntry(client, {
            transactionId: ledgerId,
            walletId: wallet.id,
            entryType: "CREDIT",
            amount: reservedAmount.toFixed(),
            balanceAfter: lockedAfter,
        });
        await assertLedgerBalances(client, ledgerId);

        await client.query("COMMIT");
        orderId = orderResult.rows[0].id;
    } catch (error) {
        try {
            await client.query("ROLLBACK");
        } catch (rollbackError) {
            releaseError = rollbackError;
            throw new AggregateError(
                [error, rollbackError],
                "Order placement failed and its transaction could not be rolled back",
                { cause: error }
            );
        }
        throw error;
    } finally {
        client.release(releaseError);
    }

    return matchOrder(orderId);
};

export const getOrders = async (userId, status) => {
    const values = [userId];
    let statusClause = "";
    if (status) {
        values.push(status);
        statusClause = ` AND o.status = $2`;
    }
    const result = await pool.query(
        `
        SELECT o.*, tp.symbol
        FROM "Order" o
        JOIN "TradingPair" tp ON tp.id = o."tradingPairId"
        WHERE o."userId" = $1${statusClause}
        ORDER BY o."createdAt" DESC
        `,
        values
    );
    return result.rows;
};

export const cancelOrder = async (userId, orderId) => {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const result = await client.query(
            `
            SELECT *
            FROM "Order"
            WHERE id = $1 AND "userId" = $2
            FOR UPDATE
            `,
            [orderId, userId]
        );
        if (result.rowCount === 0) {
            const error = new Error("Order not found");
            error.statusCode = 404;
            throw error;
        }
        const order = result.rows[0];
        if (!["PENDING", "OPEN", "PARTIALLY_FILLED"].includes(order.status)) {
            const error = new Error("Order cannot be cancelled");
            error.statusCode = 409;
            throw error;
        }

        const pairResult = await client.query(
            `SELECT symbol, "baseAssetId", "quoteAssetId" FROM "TradingPair" WHERE id = $1`,
            [order.tradingPairId]
        );
        const pair = pairResult.rows[0];
        const remaining = decimal(order.quantity).minus(order.filledQuantity);
        const reservedAssetId =
            order.side === "BUY" ? pair.quoteAssetId : pair.baseAssetId;

        const walletResult = await client.query(
            `SELECT * FROM "Wallet"
             WHERE "userId" = $1 AND "assetId" = $2
             FOR UPDATE`,
            [userId, reservedAssetId]
        );
        if (walletResult.rowCount === 0) {
            throw new Error("Order reservation wallet is missing");
        }
        const wallet = walletResult.rows[0];
        const reservedAmount = order.side === "BUY"
            ? order.orderType === "MARKET"
                ? await getMarketBuyReservedRemainder(client, order.id, wallet.id)
                : remaining.times(order.price)
            : remaining;

        if (reservedAmount.gt(0)) {
            const releaseResult = await client.query(
                `
                UPDATE "Wallet"
                SET "availableBalance" = "availableBalance" + $1,
                    "lockedBalance" = "lockedBalance" - $1,
                    "updatedAt" = CURRENT_TIMESTAMP
                WHERE id = $2
                  AND "lockedBalance" >= $1
                `,
                [reservedAmount.toFixed(), wallet.id]
            );
            if (releaseResult.rowCount === 0) {
                throw new Error("Locked balance could not be released");
            }

            const ledgerId = await addLedgerTransaction(client, {
                type: "TRADE",
                referenceId: order.id,
                referenceType: "Order",
                idempotencyKey: `order-cancel:${order.id}`,
                description: "Remaining order reservation released",
            });
            await addLedgerEntry(client, {
                transactionId: ledgerId,
                walletId: wallet.id,
                entryType: "DEBIT",
                amount: reservedAmount.toFixed(),
                balanceAfter: decimal(wallet.lockedBalance).minus(reservedAmount).toFixed(),
            });
            await addLedgerEntry(client, {
                transactionId: ledgerId,
                walletId: wallet.id,
                entryType: "CREDIT",
                amount: reservedAmount.toFixed(),
                balanceAfter: decimal(wallet.availableBalance).plus(reservedAmount).toFixed(),
            });
            await assertLedgerBalances(client, ledgerId);
        }

        await client.query(
            `
            UPDATE "Order"
            SET status = 'CANCELLED',
                "updatedAt" = CURRENT_TIMESTAMP,
                "completedAt" = CURRENT_TIMESTAMP
            WHERE id = $1
            `,
            [orderId]
        );
        await client.query("COMMIT");
        emitTradingUpdate({
            pairSymbol: pair.symbol,
            userIds: [order.userId],
            order: { ...order, status: "CANCELLED" },
            reason: "order-cancelled",
        });
        return { ...order, status: "CANCELLED" };
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
};

export const matchOrder = async (orderId) => {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");

        const orderPairResult = await client.query(
            `SELECT "tradingPairId" FROM "Order" WHERE id = $1`,
            [orderId]
        );
        if (orderPairResult.rowCount === 0) {
            await client.query("ROLLBACK");
            return null;
        }
        await client.query(
            `SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`,
            ["order-match", String(orderPairResult.rows[0].tradingPairId)]
        );

        const takerResult = await client.query(
            `SELECT * FROM "Order" WHERE id = $1 FOR UPDATE`,
            [orderId]
        );
        if (takerResult.rowCount === 0) {
            await client.query("ROLLBACK");
            return null;
        }
        const taker = takerResult.rows[0];
        if (!["PENDING", "OPEN", "PARTIALLY_FILLED"].includes(taker.status)) {
            await client.query("COMMIT");
            return taker;
        }
        const pairInfoResult = await client.query(
            `SELECT symbol, "baseAssetId", "quoteAssetId", "quantityPrecision"
             FROM "TradingPair" WHERE id = $1`,
            [taker.tradingPairId]
        );
        const pairInfo = pairInfoResult.rows[0];
        const affectedUserIds = new Set([taker.userId]);
        let marketBuyQuoteRemaining = null;
        if (taker.side === "BUY" && taker.orderType === "MARKET") {
            marketBuyQuoteRemaining = await getMarketBuyReservedRemainder(
                client,
                taker.id
            );
        }

        const oppositeSide = taker.side === "BUY" ? "SELL" : "BUY";
        const priceClause =
            taker.orderType === "LIMIT"
                ? taker.side === "BUY"
                    ? `AND o.price <= $2`
                    : `AND o.price >= $2`
                : "";
        const values =
            taker.orderType === "LIMIT"
                ? [taker.tradingPairId, taker.price]
                : [taker.tradingPairId];
        const orderBy =
            taker.side === "BUY"
                ? `o.price ASC, o."createdAt" ASC`
                : `o.price DESC, o."createdAt" ASC`;

        const makers = await client.query(
            `
            SELECT o.*
            FROM "Order" o
            WHERE o."tradingPairId" = $1
              AND o.side = $${values.length + 1}
              AND o."orderType" = 'LIMIT'
              AND o."userId" <> $${values.length + 2}
              AND o.status IN ('OPEN', 'PARTIALLY_FILLED', 'PENDING')
              ${priceClause}
            ORDER BY ${orderBy}
            FOR UPDATE OF o
            `,
            [...values, oppositeSide, taker.userId]
        );

        let remaining = decimal(taker.quantity).minus(taker.filledQuantity);
        let takerFilled = decimal(taker.filledQuantity);
        for (const maker of makers.rows) {
            if (remaining.lte(0)) break;

            const makerRemaining =
                decimal(maker.quantity).minus(maker.filledQuantity);
            const fillPrice =
                taker.orderType === "MARKET"
                    ? decimal(maker.price)
                    : decimal(maker.price);
            if (!fillPrice || fillPrice.lte(0)) continue;

            let fillQuantity = Decimal.min(remaining, makerRemaining);
            if (marketBuyQuoteRemaining !== null) {
                const quantityPrecision = Number(pairInfo.quantityPrecision);
                const quantityStep = new Decimal(10).pow(-quantityPrecision);
                const affordableQuantity = marketBuyQuoteRemaining
                    .div(fillPrice)
                    .toDecimalPlaces(quantityPrecision, Decimal.ROUND_DOWN);
                fillQuantity = Decimal.min(fillQuantity, affordableQuantity);

                while (
                    fillQuantity.gt(0)
                    && fillQuantity.times(fillPrice).gt(marketBuyQuoteRemaining)
                ) {
                    fillQuantity = fillQuantity.minus(quantityStep);
                }
                if (fillQuantity.lte(0)) break;
            }

            const tradeValue = fillQuantity.times(fillPrice);
            if (marketBuyQuoteRemaining !== null) {
                marketBuyQuoteRemaining = marketBuyQuoteRemaining.minus(tradeValue);
            }

            const tradeResult = await client.query(
                `
                INSERT INTO "Trade" (
                    "tradingPairId",
                    "buyOrderId",
                    "sellOrderId",
                    price,
                    quantity,
                    "buyerFee",
                    "sellerFee"
                )
                VALUES ($1, $2, $3, $4, $5, 0, 0)
                RETURNING *
                `,
                [
                    taker.tradingPairId,
                    taker.side === "BUY" ? taker.id : maker.id,
                    taker.side === "SELL" ? taker.id : maker.id,
                    fillPrice.toFixed(),
                    fillQuantity.toFixed(),
                ]
            );

            const trade = tradeResult.rows[0];
            const pairResult = await client.query(
                `SELECT symbol, "baseAssetId", "quoteAssetId" FROM "TradingPair" WHERE id = $1`,
                [taker.tradingPairId]
            );
            const pair = pairResult.rows[0];

            const buyOrderId = taker.side === "BUY" ? taker.id : maker.id;
            const sellOrderId = taker.side === "SELL" ? taker.id : maker.id;
            const buyOrder = await client.query(
                `SELECT "userId" FROM "Order" WHERE id = $1`,
                [buyOrderId]
            );
            const sellOrder = await client.query(
                `SELECT "userId" FROM "Order" WHERE id = $1`,
                [sellOrderId]
            );
            affectedUserIds.add(buyOrder.rows[0].userId);
            affectedUserIds.add(sellOrder.rows[0].userId);

            await client.query(
                `
                INSERT INTO "Wallet" ("userId", "assetId")
                VALUES ($1, $2), ($3, $4)
                ON CONFLICT ("userId", "assetId") DO NOTHING
                `,
                [
                    buyOrder.rows[0].userId,
                    pair.baseAssetId,
                    sellOrder.rows[0].userId,
                    pair.quoteAssetId,
                ]
            );

            const buyerWallet = await client.query(
                `SELECT * FROM "Wallet"
                 WHERE "userId" = $1 AND "assetId" = $2
                 FOR UPDATE`,
                [buyOrder.rows[0].userId, pair.baseAssetId]
            );
            const buyerQuoteWallet = await client.query(
                `SELECT * FROM "Wallet"
                 WHERE "userId" = $1 AND "assetId" = $2
                 FOR UPDATE`,
                [buyOrder.rows[0].userId, pair.quoteAssetId]
            );
            const sellerWallet = await client.query(
                `SELECT * FROM "Wallet"
                 WHERE "userId" = $1 AND "assetId" = $2
                 FOR UPDATE`,
                [sellOrder.rows[0].userId, pair.baseAssetId]
            );
            const sellerQuoteWallet = await client.query(
                `SELECT * FROM "Wallet"
                 WHERE "userId" = $1 AND "assetId" = $2
                 FOR UPDATE`,
                [sellOrder.rows[0].userId, pair.quoteAssetId]
            );

            if (
                buyerWallet.rowCount === 0 ||
                buyerQuoteWallet.rowCount === 0 ||
                sellerWallet.rowCount === 0 ||
                sellerQuoteWallet.rowCount === 0
            ) {
                throw new Error("Trade wallets are missing");
            }

            await client.query(
                `
                UPDATE "Wallet"
                SET "availableBalance" = "availableBalance" + $1,
                    "updatedAt" = CURRENT_TIMESTAMP
                WHERE id = $2
                `,
                [fillQuantity.toFixed(), buyerWallet.rows[0].id]
            );
            const buyerLimitRefund =
                buyOrderId === taker.id &&
                taker.orderType === "LIMIT"
                    ? fillQuantity.times(decimal(taker.price).minus(fillPrice))
                    : new Decimal(0);
            const buyerQuoteDebit = tradeValue.plus(buyerLimitRefund);
            const buyerQuoteResult = await client.query(
                `
                UPDATE "Wallet"
                SET "lockedBalance" = "lockedBalance" - $1,
                    "availableBalance" = "availableBalance" + $2,
                    "updatedAt" = CURRENT_TIMESTAMP
                WHERE id = $3
                  AND "lockedBalance" >= $1
                `,
                [buyerQuoteDebit.toFixed(), buyerLimitRefund.toFixed(), buyerQuoteWallet.rows[0].id]
            );
            if (buyerQuoteResult.rowCount === 0) {
                throw new Error("Buyer quote locked balance is insufficient");
            }
            const sellerBaseResult = await client.query(
                `
                UPDATE "Wallet"
                SET "lockedBalance" = "lockedBalance" - $1,
                    "updatedAt" = CURRENT_TIMESTAMP
                WHERE id = $2
                  AND "lockedBalance" >= $1
                `,
                [fillQuantity.toFixed(), sellerWallet.rows[0].id]
            );
            if (sellerBaseResult.rowCount === 0) {
                throw new Error("Seller base locked balance is insufficient");
            }
            const sellerQuoteResult = await client.query(
                `
                UPDATE "Wallet"
                SET "availableBalance" = "availableBalance" + $1,
                    "updatedAt" = CURRENT_TIMESTAMP
                WHERE id = $2
                `,
                [tradeValue.toFixed(), sellerQuoteWallet.rows[0].id]
            );
            if (sellerQuoteResult.rowCount === 0) {
                throw new Error("Seller quote wallet update failed");
            }

            const ledgerId = await addLedgerTransaction(client, {
                type: "TRADE",
                referenceId: trade.id,
                referenceType: "Trade",
                idempotencyKey: `trade:${trade.id}`,
                description: buyerLimitRefund.gt(0)
                    ? "Order matched; limit-price improvement released"
                    : "Order matched",
            });

            await addLedgerEntry(client, {
                transactionId: ledgerId,
                walletId: buyerWallet.rows[0].id,
                entryType: "CREDIT",
                amount: fillQuantity.toFixed(),
                balanceAfter: decimal(buyerWallet.rows[0].availableBalance)
                    .plus(fillQuantity)
                    .toFixed(),
            });
            await addLedgerEntry(client, {
                transactionId: ledgerId,
                walletId: buyerQuoteWallet.rows[0].id,
                entryType: "DEBIT",
                amount: buyerQuoteDebit.toFixed(),
                balanceAfter: decimal(buyerQuoteWallet.rows[0].lockedBalance)
                    .minus(buyerQuoteDebit)
                    .toFixed(),
            });
            await addLedgerEntry(client, {
                transactionId: ledgerId,
                walletId: sellerWallet.rows[0].id,
                entryType: "DEBIT",
                amount: fillQuantity.toFixed(),
                balanceAfter: decimal(sellerWallet.rows[0].lockedBalance)
                    .minus(fillQuantity)
                    .toFixed(),
            });
            await addLedgerEntry(client, {
                transactionId: ledgerId,
                walletId: sellerQuoteWallet.rows[0].id,
                entryType: "CREDIT",
                amount: tradeValue.toFixed(),
                balanceAfter: decimal(sellerQuoteWallet.rows[0].availableBalance)
                    .plus(tradeValue)
                    .toFixed(),
            });
            if (buyerLimitRefund.gt(0)) {
                await addLedgerEntry(client, {
                    transactionId: ledgerId,
                    walletId: buyerQuoteWallet.rows[0].id,
                    entryType: "CREDIT",
                    amount: buyerLimitRefund.toFixed(),
                    balanceAfter: decimal(buyerQuoteWallet.rows[0].availableBalance)
                        .plus(buyerLimitRefund)
                        .toFixed(),
                });
            }
            await assertLedgerBalances(client, ledgerId);

            const newTakerFilled = takerFilled.plus(fillQuantity);
            takerFilled = newTakerFilled;
            const newMakerFilled =
                decimal(maker.filledQuantity).plus(fillQuantity);
            const takerPreviousAverage = decimal(taker.averageFillPrice || 0);
            const makerPreviousAverage = decimal(maker.averageFillPrice || 0);
            const takerPreviousFilled = takerFilled.minus(fillQuantity);
            const makerPreviousFilled = decimal(maker.filledQuantity);
            const newTakerAverage = takerPreviousFilled.plus(fillQuantity).gt(0)
                ? takerPreviousAverage.times(takerPreviousFilled)
                    .plus(fillPrice.times(fillQuantity))
                    .div(takerPreviousFilled.plus(fillQuantity))
                : fillPrice;
            taker.averageFillPrice = newTakerAverage.toFixed();
            const newMakerAverage = makerPreviousFilled.plus(fillQuantity).gt(0)
                ? makerPreviousAverage.times(makerPreviousFilled)
                    .plus(fillPrice.times(fillQuantity))
                    .div(makerPreviousFilled.plus(fillQuantity))
                : fillPrice;
            remaining = remaining.minus(fillQuantity);

            await client.query(
                `
                UPDATE "Order"
                SET "filledQuantity" = $1,
                    status = $2::"OrderStatus",
                    "averageFillPrice" = $3,
                    "updatedAt" = CURRENT_TIMESTAMP,
                    "completedAt" = CASE
                        WHEN $2::"OrderStatus" IN (
                            'FILLED'::"OrderStatus",
                            'CANCELLED'::"OrderStatus",
                            'REJECTED'::"OrderStatus",
                            'EXPIRED'::"OrderStatus"
                        )
                        THEN CURRENT_TIMESTAMP ELSE "completedAt" END
                WHERE id = $4
                `,
                [
                    newTakerFilled.toFixed(),
                    newTakerFilled.eq(taker.quantity)
                        ? "FILLED"
                        : "PARTIALLY_FILLED",
                    newTakerAverage.toFixed(),
                    taker.id,
                ]
            );

            await client.query(
                `
                UPDATE "Order"
                SET "filledQuantity" = $1,
                    status = $2::"OrderStatus",
                    "averageFillPrice" = $3,
                    "updatedAt" = CURRENT_TIMESTAMP,
                    "completedAt" = CASE WHEN $2::"OrderStatus" = 'FILLED'::"OrderStatus"
                        THEN CURRENT_TIMESTAMP ELSE "completedAt" END
                WHERE id = $4
                `,
                [
                    newMakerFilled.toFixed(),
                    newMakerFilled.eq(maker.quantity)
                        ? "FILLED"
                        : "PARTIALLY_FILLED",
                    newMakerAverage.toFixed(),
                    maker.id,
                ]
            );
        }

        if (remaining.gt(0) && taker.orderType === "MARKET") {
            const reservedAssetId = taker.side === "BUY"
                ? pairInfo.quoteAssetId
                : pairInfo.baseAssetId;
            const walletResult = await client.query(
                `
                SELECT id, "availableBalance", "lockedBalance"
                FROM "Wallet"
                WHERE "userId" = $1 AND "assetId" = $2
                FOR UPDATE
                `,
                [taker.userId, reservedAssetId]
            );
            if (walletResult.rowCount === 0) {
                throw new Error("Market order reservation wallet is missing");
            }

            const wallet = walletResult.rows[0];
            let releaseAmount = remaining;
            if (taker.side === "BUY") {
                releaseAmount = await getMarketBuyReservedRemainder(
                    client,
                    taker.id,
                    wallet.id
                );
            }

            if (releaseAmount.gt(0)) {
                if (decimal(wallet.lockedBalance).lt(releaseAmount)) {
                    throw new Error("Market order locked balance is insufficient");
                }
                const lockedAfter = decimal(wallet.lockedBalance)
                    .minus(releaseAmount);
                const availableAfter = decimal(wallet.availableBalance)
                    .plus(releaseAmount);
                const releaseResult = await client.query(
                    `
                    UPDATE "Wallet"
                    SET "availableBalance" = $1,
                        "lockedBalance" = $2,
                        "updatedAt" = CURRENT_TIMESTAMP
                    WHERE id = $3
                      AND "lockedBalance" >= $4
                    `,
                    [
                        availableAfter.toFixed(),
                        lockedAfter.toFixed(),
                        wallet.id,
                        releaseAmount.toFixed(),
                    ]
                );
                if (releaseResult.rowCount === 0) {
                    throw new Error("Market order remaining balance could not be released");
                }

                const ledgerId = await addLedgerTransaction(client, {
                    type: "TRADE",
                    referenceId: taker.id,
                    referenceType: "Order",
                    idempotencyKey: `order-market-remainder:${taker.id}`,
                    description: "Unfilled market order balance released",
                });
                await addLedgerEntry(client, {
                    transactionId: ledgerId,
                    walletId: wallet.id,
                    entryType: "DEBIT",
                    amount: releaseAmount.toFixed(),
                    balanceAfter: lockedAfter.toFixed(),
                });
                await addLedgerEntry(client, {
                    transactionId: ledgerId,
                    walletId: wallet.id,
                    entryType: "CREDIT",
                    amount: releaseAmount.toFixed(),
                    balanceAfter: availableAfter.toFixed(),
                });
                await assertLedgerBalances(client, ledgerId);
            }
        }

        if (remaining.gt(0) && taker.orderType === "LIMIT") {
            await client.query(
                `
                UPDATE "Order"
                SET status = CASE
                    WHEN "filledQuantity" > 0 THEN 'PARTIALLY_FILLED'::"OrderStatus"
                    ELSE 'OPEN'::"OrderStatus"
                END,
                    "updatedAt" = CURRENT_TIMESTAMP
                WHERE id = $1
                `,
                [taker.id]
            );
        } else if (remaining.gt(0)) {
            await client.query(
                `
                UPDATE "Order"
                SET status = 'REJECTED'::"OrderStatus",
                    "updatedAt" = CURRENT_TIMESTAMP,
                    "completedAt" = CURRENT_TIMESTAMP
                WHERE id = $1
                `,
                [taker.id]
            );
        }

        await client.query("COMMIT");
        const final = await pool.query(
            `SELECT * FROM "Order" WHERE id = $1`,
            [taker.id]
        );
        emitTradingUpdate({
            pairSymbol: pairInfo?.symbol,
            pairId: taker.tradingPairId,
            userIds: [...affectedUserIds],
            order: final.rows[0],
            reason: "order-matched",
        });
        return final.rows[0];
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
};
