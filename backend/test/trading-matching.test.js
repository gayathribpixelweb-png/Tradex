import assert from "node:assert/strict";
import Decimal from "decimal.js";
import { afterEach, test } from "node:test";
import pool from "../src/config/db.js";
import { matchOrder } from "../src/services/tradingService.js";

const originalConnect = pool.connect;
const originalQuery = pool.query;

afterEach(() => {
    pool.connect = originalConnect;
    pool.query = originalQuery;
});

test("matches a limit buy against a lower-priced maker and refunds the unused reservation", async () => {
    const statements = [];
    const ledgerEntries = [];
    const wallets = new Map([
        ["buyer-btc", { id: "buyer-btc", availableBalance: "0", lockedBalance: "0" }],
        ["buyer-usdt", { id: "buyer-usdt", availableBalance: "91", lockedBalance: "9" }],
        ["seller-btc", { id: "seller-btc", availableBalance: "0", lockedBalance: "0.01" }],
        ["seller-usdt", { id: "seller-usdt", availableBalance: "0", lockedBalance: "0" }],
    ]);
    const maker = {
        id: "sell-order",
        "tradingPairId": "pair-id",
        side: "SELL",
        orderType: "LIMIT",
        status: "OPEN",
        price: "50",
        quantity: "0.01000000",
        filledQuantity: "0",
        averageFillPrice: null,
        "userId": "seller",
    };
    const taker = {
        id: "buy-order",
        "tradingPairId": "pair-id",
        side: "BUY",
        orderType: "LIMIT",
        status: "PENDING",
        price: "900",
        quantity: "0.01000000",
        filledQuantity: "0",
        averageFillPrice: null,
        "userId": "buyer",
    };

    pool.connect = () => ({
        async query(statement, values = []) {
            const sql = statement.replace(/\s+/g, " ").trim();
            statements.push({ sql, values });

            if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
                return { rows: [], rowCount: 0 };
            }
            if (sql.startsWith('SELECT "tradingPairId" FROM "Order"')) {
                return { rows: [{ tradingPairId: "pair-id" }], rowCount: 1 };
            }
            if (sql.startsWith("SELECT pg_advisory_xact_lock")) {
                return { rows: [], rowCount: 1 };
            }
            if (sql.startsWith('SELECT * FROM "Order" WHERE id = $1 FOR UPDATE')) {
                return { rows: [taker], rowCount: 1 };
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
            if (sql.includes('FROM "Order" o')) {
                return { rows: [maker], rowCount: 1 };
            }
            if (sql.startsWith('INSERT INTO "Trade"')) {
                return {
                    rows: [{ id: "trade-id", executedAt: new Date().toISOString() }],
                    rowCount: 1,
                };
            }
            if (sql.startsWith('SELECT "userId" FROM "Order"')) {
                return { rows: [{ userId: values[0] === "buy-order" ? "buyer" : "seller" }], rowCount: 1 };
            }
            if (sql.startsWith('INSERT INTO "Wallet"')) {
                return { rows: [], rowCount: 0 };
            }
            if (sql.startsWith('SELECT * FROM "Wallet"')) {
                const userId = values[0];
                const assetId = values[1];
                const walletId = userId === "buyer" && assetId === "btc"
                    ? "buyer-btc"
                    : userId === "buyer" && assetId === "usdt"
                        ? "buyer-usdt"
                        : userId === "seller" && assetId === "btc"
                            ? "seller-btc"
                            : "seller-usdt";
                return {
                    rows: [{ ...wallets.get(walletId) }],
                    rowCount: 1,
                };
            }
            if (sql.startsWith('UPDATE "Wallet"')) {
                const wallet = wallets.get(values.at(-1));
                if (sql.includes('"lockedBalance" = "lockedBalance" - $1') &&
                    sql.includes('"availableBalance" = "availableBalance" + $2')) {
                    wallet.lockedBalance = new Decimal(wallet.lockedBalance)
                        .minus(values[0]).toFixed();
                    wallet.availableBalance = new Decimal(wallet.availableBalance)
                        .plus(values[1]).toFixed();
                } else if (sql.includes('"lockedBalance" = "lockedBalance" - $1')) {
                    wallet.lockedBalance = new Decimal(wallet.lockedBalance)
                        .minus(values[0]).toFixed();
                } else {
                    wallet.availableBalance = new Decimal(wallet.availableBalance)
                        .plus(values[0]).toFixed();
                }
                return { rows: [], rowCount: 1 };
            }
            if (sql.startsWith('SELECT id FROM "LedgerTransaction"')) {
                return { rows: [], rowCount: 0 };
            }
            if (sql.startsWith('INSERT INTO "LedgerTransaction"')) {
                return { rows: [{ id: `ledger-${statements.filter((item) => item.sql.startsWith('INSERT INTO "LedgerTransaction"')).length}` }], rowCount: 1 };
            }
            if (sql.startsWith('INSERT INTO "LedgerEntry"')) {
                ledgerEntries.push({
                    transactionId: values[0],
                    entryType: values[2],
                    amount: values[3],
                });

                return { rows: [{ id: "entry-id" }], rowCount: 1 };
            }
            if (sql.startsWith("SELECT COALESCE(SUM(amount)")) {
                const entries = ledgerEntries.filter((entry) => entry.transactionId === values[0]);
                const sum = (type) => entries
                    .filter((entry) => entry.entryType === type)
                    .reduce((total, entry) => total.plus(entry.amount), new Decimal(0))
                    .toFixed();
                return { rows: [{ credit: sum("CREDIT"), debit: sum("DEBIT") }], rowCount: 1 };
            }
            if (sql.startsWith('UPDATE "Order"')) {
                if (sql.includes('"filledQuantity"')) {
                    const order = values[3] === taker.id ? taker : maker;
                    Object.assign(order, {
                        filledQuantity: values[0],
                        status: values[1],
                        averageFillPrice: values[2],
                    });
                }
                return { rows: [], rowCount: 1 };
            }
            throw new Error(`Unexpected SQL in trading matching test: ${sql}`);
        },
        release() {},
    });

    pool.query = async (statement) => {
        const sql = statement.replace(/\s+/g, " ").trim();
        if (sql === 'SELECT * FROM "Order" WHERE id = $1') {
            return { rows: [{ ...taker }], rowCount: 1 };
        }
        throw new Error(`Unexpected pool SQL in trading matching test: ${sql}`);
    };

    const result = await matchOrder("buy-order");

    assert.equal(result.status, "FILLED");
    assert.equal(result.filledQuantity, "0.01");
    const tradeInsert = statements.find((item) => item.sql.startsWith('INSERT INTO "Trade"'));
    assert.deepEqual(tradeInsert.values.slice(3), ["50", "0.01"]);
    assert.match(tradeInsert.sql, /VALUES \(\$1, \$2, \$3, \$4, \$5, 0, 0\)/);

    const buyerQuoteUpdate = statements.find((item) =>
        item.sql.startsWith('UPDATE "Wallet"') &&
        item.values?.includes("buyer-usdt")
    );
    assert.ok(buyerQuoteUpdate);
    assert.equal(buyerQuoteUpdate.values[0], "9");
    assert.equal(buyerQuoteUpdate.values[1], "8.5");

    const buyerBaseUpdate = statements.find((item) =>
        item.sql.startsWith('UPDATE "Wallet"') &&
        item.values?.includes("buyer-btc")
    );
    const sellerBaseUpdate = statements.find((item) =>
        item.sql.startsWith('UPDATE "Wallet"') &&
        item.values?.includes("seller-btc")
    );
    const sellerQuoteUpdate = statements.find((item) =>
        item.sql.startsWith('UPDATE "Wallet"') &&
        item.values?.includes("seller-usdt")
    );
    assert.equal(buyerBaseUpdate.values[0], "0.01");
    assert.equal(sellerBaseUpdate.values[0], "0.01");
    assert.equal(sellerQuoteUpdate.values[0], "0.5");
    assert.deepEqual(wallets.get("buyer-usdt"), {
        id: "buyer-usdt",
        availableBalance: "99.5",
        lockedBalance: "0",
    });
    assert.deepEqual(wallets.get("buyer-btc"), {
        id: "buyer-btc",
        availableBalance: "0.01",
        lockedBalance: "0",
    });
    assert.deepEqual(wallets.get("seller-btc"), {
        id: "seller-btc",
        availableBalance: "0",
        lockedBalance: "0",
    });
    assert.deepEqual(wallets.get("seller-usdt"), {
        id: "seller-usdt",
        availableBalance: "0.5",
        lockedBalance: "0",
    });

    const buyerQuoteEntries = statements.filter((item) =>
        item.sql.startsWith('INSERT INTO "LedgerEntry"') &&
        item.values?.[1] === "buyer-usdt" &&
        item.values?.[0] === "ledger-1"
    );
    assert.deepEqual(buyerQuoteEntries.map((item) => [
        item.values[2],
        item.values[3],
        item.values[4],
    ]), [
        ["DEBIT", "9", "0"],
        ["CREDIT", "8.5", "99.5"],
    ]);
    assert.equal(statements.some((item) =>
        item.sql.startsWith('INSERT INTO "LedgerTransaction"') &&
        ["ORDER_REFUND", "ORDER_CANCEL"].includes(item.values?.[0])
    ), false);
    const executedTradeCount = statements.filter(
        (item) => item.sql.startsWith('INSERT INTO "Trade"')
    ).length;
    const retriedOrder = await matchOrder("buy-order");
    assert.equal(retriedOrder.status, "FILLED");
    assert.equal(
        statements.filter((item) => item.sql.startsWith('INSERT INTO "Trade"')).length,
        executedTradeCount
    );
});

test("does not match or settle an order already cancelled before it acquires the order lock", async () => {
    const statements = [];
    pool.connect = () => ({
        async query(statement) {
            const sql = statement.replace(/\s+/g, " ").trim();
            statements.push(sql);
            if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
                return { rows: [], rowCount: 0 };
            }
            if (sql.startsWith('SELECT "tradingPairId" FROM "Order"')) {
                return { rows: [{ tradingPairId: "pair-id" }], rowCount: 1 };
            }
            if (sql.startsWith("SELECT pg_advisory_xact_lock")) {
                return { rows: [], rowCount: 1 };
            }
            if (sql.startsWith('SELECT * FROM "Order" WHERE id = $1 FOR UPDATE')) {
                return {
                    rows: [{ id: "cancelled-order", status: "CANCELLED" }],
                    rowCount: 1,
                };
            }
            throw new Error(`Unexpected SQL in cancelled-order test: ${sql}`);
        },
        release() {},
    });

    const result = await matchOrder("cancelled-order");

    assert.equal(result.status, "CANCELLED");
    assert.deepEqual(statements, [
        "BEGIN",
        'SELECT "tradingPairId" FROM "Order" WHERE id = $1',
        "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
        'SELECT * FROM "Order" WHERE id = $1 FOR UPDATE',
        "COMMIT",
    ]);
});
