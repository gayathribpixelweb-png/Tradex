import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import pool from "../src/config/db.js";
import { createOrder } from "../src/services/tradingService.js";

const originalConnect = pool.connect;
const originalQuery = pool.query;

afterEach(() => {
    pool.connect = originalConnect;
    pool.query = originalQuery;
});

const installPlacementPool = ({ failMatching = false } = {}) => {
    const pair = {
        id: "pair-id",
        isActive: true,
        pricePrecision: 8,
        quantityPrecision: 8,
        minimumOrderQuantity: "0.001",
        minimumOrderValue: "0",
        baseAssetId: "btc",
        quoteAssetId: "usdt",
    };
    const wallet = {
        id: "seller-btc",
        userId: "seller",
        assetId: "btc",
        availableBalance: "1",
        lockedBalance: "0",
    };
    const state = {
        order: null,
        orderInserts: 0,
        ledgerTransactions: [],
        ledgerEntries: [],
        placementCommands: [],
        matchingCommands: [],
        placementReleased: false,
        matchingStartedAfterRelease: false,
        matchingAttempts: 0,
    };

    const placementClient = () => ({
        async query(statement, values = []) {
            const sql = statement.replace(/\s+/g, " ").trim();
            state.placementCommands.push(sql);

            if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) {
                return { rows: [], rowCount: 0 };
            }
            if (sql.startsWith('SELECT * FROM "TradingPair"')) {
                return { rows: [{ ...pair }], rowCount: 1 };
            }
            if (sql.startsWith("SELECT pg_advisory_xact_lock")) {
                return { rows: [], rowCount: 1 };
            }
            if (sql.includes('FROM "Order"') && sql.includes('"idempotencyKey"')) {
                const exists = state.order?.userId === values[0]
                    && state.order.idempotencyKey === values[1];
                return {
                    rows: exists ? [{ ...state.order }] : [],
                    rowCount: exists ? 1 : 0,
                };
            }
            if (sql.startsWith('SELECT id, "availableBalance", "lockedBalance"')) {
                return { rows: [{ ...wallet }], rowCount: 1 };
            }
            if (sql.startsWith('UPDATE "Wallet"')) {
                wallet.availableBalance = values[0];
                wallet.lockedBalance = values[1];
                return { rows: [], rowCount: 1 };
            }
            if (sql.startsWith('INSERT INTO "Order"')) {
                state.orderInserts += 1;
                state.order = {
                    id: "order-id",
                    userId: values[0],
                    tradingPairId: values[1],
                    side: values[2],
                    orderType: values[3],
                    status: "PENDING",
                    price: values[4],
                    quantity: values[5],
                    filledQuantity: "0",
                    averageFillPrice: null,
                    idempotencyKey: values[6],
                };
                return { rows: [{ ...state.order }], rowCount: 1 };
            }
            if (sql.startsWith('SELECT id FROM "LedgerTransaction"')) {
                const existing = state.ledgerTransactions.find(
                    (transaction) => transaction.idempotencyKey === values[0]
                );
                return {
                    rows: existing ? [{ id: existing.id }] : [],
                    rowCount: existing ? 1 : 0,
                };
            }
            if (sql.startsWith('INSERT INTO "LedgerTransaction"')) {
                const transaction = {
                    id: "reservation-ledger",
                    idempotencyKey: values[3],
                };
                state.ledgerTransactions.push(transaction);
                return { rows: [{ id: transaction.id }], rowCount: 1 };
            }
            if (sql.startsWith('INSERT INTO "LedgerEntry"')) {
                state.ledgerEntries.push({
                    transactionId: values[0],
                    entryType: values[2],
                    amount: values[3],
                });
                return { rows: [{ id: `entry-${state.ledgerEntries.length}` }], rowCount: 1 };
            }
            if (sql.startsWith("SELECT COALESCE(SUM(amount)")) {
                const entries = state.ledgerEntries.filter(
                    (entry) => entry.transactionId === values[0]
                );
                const sum = (type) => entries
                    .filter((entry) => entry.entryType === type)
                    .reduce((total, entry) => total + Number(entry.amount), 0);
                return {
                    rows: [{ credit: String(sum("CREDIT")), debit: String(sum("DEBIT")) }],
                    rowCount: 1,
                };
            }
            throw new Error(`Unexpected placement SQL: ${sql}`);
        },
        release(error) {
            state.placementReleased = true;
            state.placementReleaseError = error;
        },
    });

    const matchingClient = () => ({
        async query(statement, values = []) {
            const sql = statement.replace(/\s+/g, " ").trim();
            state.matchingCommands.push(sql);

            if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) {
                return { rows: [], rowCount: 0 };
            }
            if (sql.startsWith('SELECT "tradingPairId" FROM "Order"')) {
                return { rows: [{ tradingPairId: state.order.tradingPairId }], rowCount: 1 };
            }
            if (sql.startsWith("SELECT pg_advisory_xact_lock")) {
                return { rows: [], rowCount: 1 };
            }
            if (sql.startsWith('SELECT * FROM "Order" WHERE id = $1 FOR UPDATE')) {
                return { rows: [{ ...state.order }], rowCount: 1 };
            }
            if (sql.startsWith('SELECT symbol, "baseAssetId"')) {
                return {
                    rows: [{
                        symbol: "BTCUSDT",
                        baseAssetId: pair.baseAssetId,
                        quoteAssetId: pair.quoteAssetId,
                        quantityPrecision: pair.quantityPrecision,
                    }],
                    rowCount: 1,
                };
            }
            if (sql.includes('FROM "Order" o')) {
                if (failMatching) throw new Error("Injected matching failure");
                return { rows: [], rowCount: 0 };
            }
            if (sql.startsWith('UPDATE "Order"')) {
                state.order.status = "OPEN";
                return { rows: [], rowCount: 1 };
            }
            throw new Error(`Unexpected matching SQL: ${sql}`);
        },
        release() {},
    });

    pool.connect = () => {
        if (state.order?.status === "PENDING" && state.orderInserts > 0) {
            state.matchingAttempts += 1;
            state.matchingStartedAfterRelease = state.placementReleased;
            return matchingClient();
        }
        return placementClient();
    };
    pool.query = async (statement, values = []) => {
        const sql = statement.replace(/\s+/g, " ").trim();
        if (sql === 'SELECT * FROM "Order" WHERE id = $1') {
            return { rows: [{ ...state.order }], rowCount: state.order ? 1 : 0 };
        }
        throw new Error(`Unexpected pool SQL: ${sql}`);
    };

    return { state, wallet };
};

const limitSellRequest = {
    tradingPairId: "pair-id",
    side: "SELL",
    orderType: "LIMIT",
    price: "100",
    quantity: "0.1",
    idempotencyKey: "stable-order-key",
};

test("releases the placement connection before matching and rolls back failed matching", async () => {
    const { state, wallet } = installPlacementPool({ failMatching: true });

    await assert.rejects(
        createOrder("seller", limitSellRequest),
        /Injected matching failure/
    );

    assert.equal(state.placementReleased, true);
    assert.equal(state.matchingStartedAfterRelease, true);
    assert.equal(state.matchingAttempts, 1);
    assert.ok(state.placementCommands.includes("COMMIT"));
    assert.equal(state.placementCommands.includes("ROLLBACK"), false);
    assert.ok(state.matchingCommands.includes("ROLLBACK"));
    assert.equal(state.order.status, "PENDING");
    assert.equal(wallet.availableBalance, "0.9");
    assert.equal(wallet.lockedBalance, "0.1");
});

test("returns the existing order for a duplicate idempotency key without reserving again", async () => {
    const { state, wallet } = installPlacementPool();

    const first = await createOrder("seller", limitSellRequest);
    const ledgerEntryCount = state.ledgerEntries.length;
    const walletAfterFirst = { ...wallet };
    const duplicate = await createOrder("seller", limitSellRequest);

    assert.equal(first.id, duplicate.id);
    assert.equal(duplicate.status, "OPEN");
    assert.equal(state.orderInserts, 1);
    assert.equal(state.matchingAttempts, 1);
    assert.equal(state.ledgerEntries.length, ledgerEntryCount);
    assert.deepEqual(wallet, walletAfterFirst);
});
