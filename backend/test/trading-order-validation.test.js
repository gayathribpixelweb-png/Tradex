import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import pool from "../src/config/db.js";
import { createOrder } from "../src/services/tradingService.js";

const originalConnect = pool.connect;

afterEach(() => {
    pool.connect = originalConnect;
});

const activePair = {
    id: "pair-id",
    isActive: true,
    pricePrecision: 8,
    quantityPrecision: 8,
    minimumOrderQuantity: "0.001",
    minimumOrderValue: "0",
    baseAssetId: "btc",
    quoteAssetId: "usdt",
};

const rejectOrderAfterPairLookup = async (data, expectedMessage) => {
    const statements = [];
    pool.connect = () => ({
        async query(statement) {
            const sql = statement.replace(/\s+/g, " ").trim();
            statements.push(sql);
            if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) {
                return { rows: [], rowCount: 0 };
            }
            if (sql.startsWith('SELECT * FROM "TradingPair"')) {
                return { rows: [activePair], rowCount: 1 };
            }
            throw new Error(`Unexpected SQL in validation test: ${sql}`);
        },
        release() {},
    });

    await assert.rejects(
        createOrder("user-id", {
            tradingPairId: "pair-id",
            idempotencyKey: "validation-test",
            ...data,
        }),
        (error) => error.statusCode === 400 && error.message === expectedMessage
    );
    assert.equal(statements.some((sql) => sql.includes('FROM "Wallet"')), false);
    assert.equal(statements.some((sql) => sql.startsWith('INSERT INTO "Order"')), false);
};

for (const side of ["BUY", "SELL"]) {
    for (const orderType of ["LIMIT", "MARKET"]) {
        test(`rejects quantity above 10 for ${side} ${orderType} before reserving funds`, async () => {
            await rejectOrderAfterPairLookup({
                side,
                orderType,
                quantity: "10.00000001",
                ...(orderType === "LIMIT" ? { price: "50" } : {}),
            }, "Maximum order quantity is 10");
        });

        test(`enforces configured minimum quantity for ${side} ${orderType}`, async () => {
            await rejectOrderAfterPairLookup({
                side,
                orderType,
                quantity: "0.00099999",
                ...(orderType === "LIMIT" ? { price: "50" } : {}),
            }, "Minimum order quantity is 0.001");
        });
    }
}

test("requires a stable idempotency key before opening a database connection", async () => {
    let connected = false;
    pool.connect = () => {
        connected = true;
        throw new Error("Database should not be reached");
    };

    await assert.rejects(
        createOrder("user-id", {
            tradingPairId: "pair-id",
            side: "BUY",
            orderType: "LIMIT",
            price: "50",
            quantity: "0.01",
        }),
        (error) => error.statusCode === 400 && error.message === "A valid idempotency key is required"
    );
    assert.equal(connected, false);
});
