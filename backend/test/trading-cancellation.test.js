import assert from "node:assert/strict";
import Decimal from "decimal.js";
import { afterEach, test } from "node:test";
import pool from "../src/config/db.js";
import { cancelOrder } from "../src/services/tradingService.js";

const originalConnect = pool.connect;

afterEach(() => {
    pool.connect = originalConnect;
});

test("cancelling a partially filled limit buy releases only its remaining quote reservation", async () => {
    const wallet = {
        id: "buyer-usdt",
        userId: "buyer",
        assetId: "usdt",
        availableBalance: "94.6",
        lockedBalance: "5.4",
    };
    const order = {
        id: "buy-order",
        userId: "buyer",
        tradingPairId: "pair-id",
        side: "BUY",
        orderType: "LIMIT",
        status: "PARTIALLY_FILLED",
        price: "900",
        quantity: "0.01",
        filledQuantity: "0.004",
    };
    const entries = [];
    const statements = [];

    pool.connect = () => ({
        async query(statement, values = []) {
            const sql = statement.replace(/\s+/g, " ").trim();
            statements.push({ sql, values });
            if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) {
                return { rows: [], rowCount: 0 };
            }
            if (sql.startsWith('SELECT * FROM "Order"')) {
                return { rows: [{ ...order }], rowCount: 1 };
            }
            if (sql.startsWith('SELECT symbol, "baseAssetId"')) {
                return {
                    rows: [{
                        symbol: "BTCUSDT",
                        baseAssetId: "btc",
                        quoteAssetId: "usdt",
                    }],
                    rowCount: 1,
                };
            }
            if (sql.startsWith('SELECT * FROM "Wallet"')) {
                return { rows: [{ ...wallet }], rowCount: 1 };
            }
            if (sql.startsWith('UPDATE "Wallet"')) {
                const amount = new Decimal(values[0]);
                wallet.availableBalance = new Decimal(wallet.availableBalance)
                    .plus(amount).toFixed();
                wallet.lockedBalance = new Decimal(wallet.lockedBalance)
                    .minus(amount).toFixed();
                return { rows: [], rowCount: 1 };
            }
            if (sql.startsWith('SELECT id FROM "LedgerTransaction"')) {
                return { rows: [], rowCount: 0 };
            }
            if (sql.startsWith('INSERT INTO "LedgerTransaction"')) {
                return { rows: [{ id: "cancel-ledger" }], rowCount: 1 };
            }
            if (sql.startsWith('INSERT INTO "LedgerEntry"')) {
                entries.push({
                    transactionId: values[0],
                    entryType: values[2],
                    amount: values[3],
                    balanceAfter: values[4],
                });
                return { rows: [{ id: `entry-${entries.length}` }], rowCount: 1 };
            }
            if (sql.startsWith("SELECT COALESCE(SUM(amount)")) {
                const transactionEntries = entries.filter(
                    (entry) => entry.transactionId === values[0]
                );
                const sum = (type) => transactionEntries
                    .filter((entry) => entry.entryType === type)
                    .reduce((total, entry) => total + Number(entry.amount), 0)
                    .toFixed(8);
                return {
                    rows: [{ credit: sum("CREDIT"), debit: sum("DEBIT") }],
                    rowCount: 1,
                };
            }
            if (sql.startsWith('UPDATE "Order" SET status =')) {
                order.status = "CANCELLED";
                return { rows: [], rowCount: 1 };
            }
            throw new Error(`Unexpected SQL in cancellation test: ${sql}`);
        },
        release() {},
    });

    const cancelled = await cancelOrder("buyer", "buy-order");

    assert.equal(cancelled.status, "CANCELLED");
    assert.equal(wallet.availableBalance, "100");
    assert.equal(wallet.lockedBalance, "0");
    assert.deepEqual(entries, [
        { transactionId: "cancel-ledger", entryType: "DEBIT", amount: "5.4", balanceAfter: "0" },
        { transactionId: "cancel-ledger", entryType: "CREDIT", amount: "5.4", balanceAfter: "100" },
    ]);
    assert.ok(statements.some(({ sql }) => sql.includes("FOR UPDATE")));
});

test("cancelling a pending market buy releases reservation net of prior fills", async () => {
    const wallet = {
        id: "buyer-usdt",
        userId: "buyer",
        assetId: "usdt",
        availableBalance: "0",
        lockedBalance: "0.3",
    };
    const order = {
        id: "market-buy",
        userId: "buyer",
        tradingPairId: "pair-id",
        side: "BUY",
        orderType: "MARKET",
        status: "PENDING",
        quantity: "0.01",
        filledQuantity: "0.004",
    };
    const entries = [];
    pool.connect = () => ({
        async query(statement, values = []) {
            const sql = statement.replace(/\s+/g, " ").trim();
            if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) {
                return { rows: [], rowCount: 0 };
            }
            if (sql.startsWith('SELECT * FROM "Order"')) {
                return { rows: [{ ...order }], rowCount: 1 };
            }
            if (sql.startsWith('SELECT symbol, "baseAssetId"')) {
                return {
                    rows: [{
                        symbol: "BTCUSDT",
                        baseAssetId: "btc",
                        quoteAssetId: "usdt",
                    }],
                    rowCount: 1,
                };
            }
            if (sql.startsWith('SELECT * FROM "Wallet"')) {
                return { rows: [{ ...wallet }], rowCount: 1 };
            }
            if (sql.includes('FROM "LedgerEntry" le')) {
                return { rows: [{ amount: "0.5" }], rowCount: 1 };
            }
            if (sql.includes('FROM "Trade"') && sql.includes("SUM(price * quantity)")) {
                assert.equal(values[0], order.id);
                return { rows: [{ amount: "0.2" }], rowCount: 1 };
            }
            if (sql.startsWith('UPDATE "Wallet"')) {
                const amount = new Decimal(values[0]);
                wallet.availableBalance = new Decimal(wallet.availableBalance)
                    .plus(amount).toFixed();
                wallet.lockedBalance = new Decimal(wallet.lockedBalance)
                    .minus(amount).toFixed();
                return { rows: [], rowCount: 1 };
            }
            if (sql.startsWith('SELECT id FROM "LedgerTransaction"')) {
                return { rows: [], rowCount: 0 };
            }
            if (sql.startsWith('INSERT INTO "LedgerTransaction"')) {
                return { rows: [{ id: "market-cancel-ledger" }], rowCount: 1 };
            }
            if (sql.startsWith('INSERT INTO "LedgerEntry"')) {
                entries.push({
                    transactionId: values[0],
                    entryType: values[2],
                    amount: values[3],
                    balanceAfter: values[4],
                });
                return { rows: [{ id: `market-entry-${entries.length}` }], rowCount: 1 };
            }
            if (sql.startsWith("SELECT COALESCE(SUM(amount)")) {
                return { rows: [{ credit: "0.3", debit: "0.3" }], rowCount: 1 };
            }
            if (sql.startsWith('UPDATE "Order" SET status =')) {
                order.status = "CANCELLED";
                return { rows: [], rowCount: 1 };
            }
            throw new Error(`Unexpected SQL in market cancellation test: ${sql}`);
        },
        release() {},
    });

    const cancelled = await cancelOrder("buyer", "market-buy");

    assert.equal(cancelled.status, "CANCELLED");
    assert.equal(wallet.availableBalance, "0.3");
    assert.equal(wallet.lockedBalance, "0");
    assert.deepEqual(entries.map(({ entryType, amount, balanceAfter }) => [
        entryType, amount, balanceAfter,
    ]), [
        ["DEBIT", "0.3", "0"],
        ["CREDIT", "0.3", "0.3"],
    ]);
});
