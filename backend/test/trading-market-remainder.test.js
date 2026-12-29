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

const valueAfter = (left, right, operation) => {
    const result = operation === "add"
        ? new Decimal(String(left)).plus(String(right))
        : new Decimal(String(left)).minus(String(right));
    return result.toFixed();
};

const installMatchingPool = ({
    taker,
    maker,
    makers,
    wallets,
    marketBuyReserve,
    failOnLedgerEntryInsert = false,
}) => {
    const makerOrders = makers || [maker];
    const orders = new Map([
        [taker.id, { ...taker }],
        ...makerOrders.map((order) => [order.id, { ...order }]),
    ]);
    const ledgerEntries = [];
    const ledgerTransactions = [];
    const tradeRows = [];
    const transactionCommands = [];
    let ledgerCounter = 0;
    let tradeCounter = 0;
    let transactionSnapshot = null;

    pool.connect = () => ({
        async query(statement, values = []) {
            const sql = statement.replace(/\s+/g, " ").trim();
            if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) {
                transactionCommands.push(sql);
                if (sql === "BEGIN") {
                    transactionSnapshot = {
                        orders: new Map([...orders].map(([id, order]) => [id, { ...order }])),
                        ledgerEntries: ledgerEntries.map((entry) => ({ ...entry })),
                        ledgerTransactions: ledgerTransactions.map((transaction) => ({ ...transaction })),
                        tradeRows: tradeRows.map((trade) => ({ ...trade })),
                        wallets: wallets.map((wallet) => ({ ...wallet })),
                    };
                } else if (sql === "ROLLBACK" && transactionSnapshot) {
                    orders.clear();
                    for (const [id, order] of transactionSnapshot.orders) {
                        orders.set(id, order);
                    }
                    ledgerEntries.splice(0, ledgerEntries.length, ...transactionSnapshot.ledgerEntries);
                    ledgerTransactions.splice(0, ledgerTransactions.length, ...transactionSnapshot.ledgerTransactions);
                    tradeRows.splice(0, tradeRows.length, ...transactionSnapshot.tradeRows);
                    wallets.forEach((wallet, index) => {
                        Object.assign(wallet, transactionSnapshot.wallets[index]);
                    });
                    transactionSnapshot = null;
                } else if (sql === "COMMIT") {
                    transactionSnapshot = null;
                }
                return { rows: [], rowCount: 0 };
            }
            if (sql.startsWith('SELECT "tradingPairId" FROM "Order"')) {
                return { rows: [{ tradingPairId: "pair-id" }], rowCount: 1 };
            }
            if (sql.startsWith("SELECT pg_advisory_xact_lock")) {
                return { rows: [], rowCount: 1 };
            }
            if (sql.startsWith('SELECT * FROM "Order" WHERE id = $1 FOR UPDATE')) {
                const order = orders.get(values[0]);
                return { rows: order ? [{ ...order }] : [], rowCount: order ? 1 : 0 };
            }
            if (sql.startsWith('SELECT symbol, "baseAssetId"')) {
                return {
                    rows: [{
                        symbol: "BTCUSDT",
                        baseAssetId: "btc",
                        quoteAssetId: "usdt",
                        quantityPrecision: 8,
                    }],
                    rowCount: 1,
                };
            }
            if (sql.includes('FROM "Order" o')) {
                const matchingMakers = makerOrders.map((order) => ({
                    ...orders.get(order.id),
                }));
                return { rows: matchingMakers, rowCount: matchingMakers.length };
            }
            if (sql.startsWith('INSERT INTO "Trade"')) {
                const trade = {
                    id: `trade-${++tradeCounter}`,
                    buyOrderId: values[1],
                    price: values[3],
                    quantity: values[4],
                    buyerFee: 0,
                    sellerFee: 0,
                    executedAt: new Date().toISOString(),
                };
                tradeRows.push(trade);
                return { rows: [trade], rowCount: 1 };
            }
            if (sql.startsWith('SELECT "userId" FROM "Order"')) {
                const order = orders.get(values[0]);
                return { rows: [{ userId: order.userId }], rowCount: 1 };
            }
            if (sql.startsWith('INSERT INTO "Wallet"')) {
                return { rows: [], rowCount: 0 };
            }
            if (sql.includes('FROM "Wallet"')) {
                const wallet = wallets.find(
                    (item) => item.userId === values[0] && item.assetId === values[1]
                );
                return { rows: wallet ? [{ ...wallet }] : [], rowCount: wallet ? 1 : 0 };
            }
            if (sql.includes('FROM "LedgerEntry" le')) {
                return {
                    rows: [{ amount: marketBuyReserve }],
                    rowCount: marketBuyReserve == null ? 0 : 1,
                };
            }
            if (sql.includes('FROM "Trade"') && sql.includes("SUM(price * quantity)")) {
                const amount = tradeRows
                    .filter((trade) => trade.buyOrderId === values[0])
                    .reduce(
                        (total, trade) => total.plus(
                            new Decimal(trade.price).times(trade.quantity)
                        ),
                        new Decimal(0)
                    );
                return { rows: [{ amount: amount.toFixed() }], rowCount: 1 };
            }
            if (sql.startsWith('UPDATE "Wallet"')) {
                const walletId = values.find((value) =>
                    wallets.some((wallet) => wallet.id === value)
                );
                const wallet = wallets.find((item) => item.id === walletId);
                if (!wallet) throw new Error(`Unknown wallet in SQL: ${sql}`);

                if (sql.includes('SET "availableBalance" = "availableBalance" + $1')) {
                    wallet.availableBalance = valueAfter(wallet.availableBalance, values[0], "add");
                } else if (sql.includes('SET "lockedBalance" = "lockedBalance" - $1, "availableBalance" = "availableBalance" + $2')) {
                    if (new Decimal(wallet.lockedBalance).lt(values[0])) {
                        return { rows: [], rowCount: 0 };
                    }
                    wallet.lockedBalance = valueAfter(wallet.lockedBalance, values[0], "subtract");
                    wallet.availableBalance = valueAfter(wallet.availableBalance, values[1], "add");
                } else if (sql.includes('SET "lockedBalance" = "lockedBalance" - $1')) {
                    wallet.lockedBalance = valueAfter(wallet.lockedBalance, values[0], "subtract");
                } else if (sql.includes('SET "availableBalance" = $1, "lockedBalance" = $2')) {
                    wallet.availableBalance = values[0];
                    wallet.lockedBalance = values[1];
                } else {
                    throw new Error(`Unexpected wallet update: ${sql}`);
                }
                return { rows: [], rowCount: 1 };
            }
            if (sql.startsWith('SELECT id FROM "LedgerTransaction"')) {
                const existing = ledgerTransactions.find(
                    (transaction) => transaction.idempotencyKey === values[0]
                );
                return { rows: existing ? [{ id: existing.id }] : [], rowCount: existing ? 1 : 0 };
            }
            if (sql.startsWith('INSERT INTO "LedgerTransaction"')) {
                const transaction = {
                    id: `ledger-${++ledgerCounter}`,
                    type: values[0],
                    idempotencyKey: values[3],
                    description: values[4],
                };
                ledgerTransactions.push(transaction);
                return { rows: [{ id: transaction.id }], rowCount: 1 };
            }
            if (sql.startsWith('INSERT INTO "LedgerEntry"')) {
                if (failOnLedgerEntryInsert) {
                    throw new Error("Injected ledger-entry failure");
                }
                ledgerEntries.push({
                    transactionId: values[0],
                    walletId: values[1],
                    entryType: values[2],
                    amount: values[3],
                    balanceAfter: values[4],
                });
                return { rows: [{ id: `entry-${ledgerEntries.length}` }], rowCount: 1 };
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
                    const order = orders.get(values[3]);
                    Object.assign(order, {
                        filledQuantity: values[0],
                        status: values[1],
                        averageFillPrice: values[2],
                    });
                } else if (sql.includes("status = 'REJECTED'")) {
                    const order = orders.get(values[0]);
                    order.status = "REJECTED";
                }
                return { rows: [], rowCount: 1 };
            }
            throw new Error(`Unexpected SQL in market remainder test: ${sql}`);
        },
        release() {},
    });

    pool.query = async (statement, values = []) => {
        const sql = statement.replace(/\s+/g, " ").trim();
        if (sql === 'SELECT * FROM "Order" WHERE id = $1') {
            const order = orders.get(values[0]);
            return { rows: order ? [{ ...order }] : [], rowCount: order ? 1 : 0 };
        }
        throw new Error(`Unexpected pool SQL in market remainder test: ${sql}`);
    };

    return {
        orders,
        ledgerEntries,
        ledgerTransactions,
        tradeRows,
        transactionCommands,
        wallets,
    };
};

test("partially filled market buy releases unused quote reservation and keeps zero fees", async () => {
    const state = installMatchingPool({
        taker: {
            id: "market-buy",
            tradingPairId: "pair-id",
            side: "BUY",
            orderType: "MARKET",
            status: "PENDING",
            quantity: "0.01",
            filledQuantity: "0",
            averageFillPrice: null,
            userId: "buyer",
        },
        maker: {
            id: "limit-sell",
            tradingPairId: "pair-id",
            side: "SELL",
            orderType: "LIMIT",
            status: "OPEN",
            price: "50",
            quantity: "0.004",
            filledQuantity: "0",
            averageFillPrice: null,
            userId: "seller",
        },
        marketBuyReserve: "0.50",
        wallets: [
            { id: "buyer-btc", userId: "buyer", assetId: "btc", availableBalance: "0", lockedBalance: "0" },
            { id: "buyer-usdt", userId: "buyer", assetId: "usdt", availableBalance: "0", lockedBalance: "0.50" },
            { id: "seller-btc", userId: "seller", assetId: "btc", availableBalance: "0", lockedBalance: "0.004" },
            { id: "seller-usdt", userId: "seller", assetId: "usdt", availableBalance: "0", lockedBalance: "0" },
        ],
    });

    const order = await matchOrder("market-buy");

    assert.equal(order.status, "REJECTED");
    assert.equal(order.filledQuantity, "0.004");
    assert.deepEqual(state.wallets.map(({ id, availableBalance, lockedBalance }) => [
        id, availableBalance, lockedBalance,
    ]), [
        ["buyer-btc", "0.004", "0"],
        ["buyer-usdt", "0.3", "0"],
        ["seller-btc", "0", "0"],
        ["seller-usdt", "0.2", "0"],
    ]);
    assert.deepEqual(state.tradeRows.map(({ price, quantity, buyerFee, sellerFee }) => [
        price, quantity, buyerFee, sellerFee,
    ]), [["50", "0.004", 0, 0]]);
    const remainderEntries = state.ledgerEntries.filter(
        (entry) => entry.walletId === "buyer-usdt" && entry.amount === "0.3"
    );
    assert.deepEqual(remainderEntries.map(({ entryType, balanceAfter }) => [
        entryType, balanceAfter,
    ]), [["DEBIT", "0"], ["CREDIT", "0.3"]]);
    assert.ok(state.ledgerTransactions.some(
        (transaction) => transaction.description === "Unfilled market order balance released"
    ));
});

test("market buy caps fills to its reserved quote when ask liquidity changes", async () => {
    const state = installMatchingPool({
        taker: {
            id: "market-buy",
            tradingPairId: "pair-id",
            side: "BUY",
            orderType: "MARKET",
            status: "PENDING",
            quantity: "0.01",
            filledQuantity: "0",
            averageFillPrice: null,
            userId: "buyer",
        },
        maker: {
            id: "limit-sell",
            tradingPairId: "pair-id",
            side: "SELL",
            orderType: "LIMIT",
            status: "OPEN",
            price: "100",
            quantity: "0.01",
            filledQuantity: "0",
            averageFillPrice: null,
            userId: "seller",
        },
        marketBuyReserve: "0.50",
        wallets: [
            { id: "buyer-btc", userId: "buyer", assetId: "btc", availableBalance: "0", lockedBalance: "0" },
            { id: "buyer-usdt", userId: "buyer", assetId: "usdt", availableBalance: "0", lockedBalance: "0.50" },
            { id: "seller-btc", userId: "seller", assetId: "btc", availableBalance: "0", lockedBalance: "0.01" },
            { id: "seller-usdt", userId: "seller", assetId: "usdt", availableBalance: "0", lockedBalance: "0" },
        ],
    });

    const order = await matchOrder("market-buy");

    assert.equal(order.status, "REJECTED");
    assert.equal(order.filledQuantity, "0.005");
    assert.deepEqual(
        state.tradeRows.map(({ price, quantity }) => [price, quantity]),
        [["100", "0.005"]]
    );
    assert.equal(
        state.tradeRows.reduce(
            (total, trade) => total.plus(
                new Decimal(trade.price).times(trade.quantity)
            ),
            new Decimal(0)
        ).toFixed(),
        "0.5"
    );
    assert.equal(
        state.wallets.find(({ id }) => id === "buyer-usdt").lockedBalance,
        "0"
    );
});

test("rolls back a market buy when the locked quote balance is below its reservation", async () => {
    const state = installMatchingPool({
        taker: {
            id: "market-buy",
            tradingPairId: "pair-id",
            side: "BUY",
            orderType: "MARKET",
            status: "PENDING",
            quantity: "0.01",
            filledQuantity: "0",
            averageFillPrice: null,
            userId: "buyer",
        },
        maker: {
            id: "limit-sell",
            tradingPairId: "pair-id",
            side: "SELL",
            orderType: "LIMIT",
            status: "OPEN",
            price: "100",
            quantity: "0.01",
            filledQuantity: "0",
            averageFillPrice: null,
            userId: "seller",
        },
        marketBuyReserve: "0.50",
        wallets: [
            { id: "buyer-btc", userId: "buyer", assetId: "btc", availableBalance: "2", lockedBalance: "0" },
            { id: "buyer-usdt", userId: "buyer", assetId: "usdt", availableBalance: "3", lockedBalance: "0.25" },
            { id: "seller-btc", userId: "seller", assetId: "btc", availableBalance: "0", lockedBalance: "0.01" },
            { id: "seller-usdt", userId: "seller", assetId: "usdt", availableBalance: "0", lockedBalance: "0" },
        ],
    });

    await assert.rejects(
        matchOrder("market-buy"),
        /Buyer quote locked balance is insufficient/
    );

    assert.deepEqual(state.transactionCommands, ["BEGIN", "ROLLBACK"]);
    assert.equal(state.tradeRows.length, 0);
    assert.equal(state.ledgerEntries.length, 0);
    assert.equal(state.ledgerTransactions.length, 0);
    assert.equal(state.orders.get("market-buy").status, "PENDING");
    assert.deepEqual(
        state.wallets.map(({ id, availableBalance, lockedBalance }) => [
            id, availableBalance, lockedBalance,
        ]),
        [
            ["buyer-btc", "2", "0"],
            ["buyer-usdt", "3", "0.25"],
            ["seller-btc", "0", "0.01"],
            ["seller-usdt", "0", "0"],
        ]
    );
});

test("rolls back trade, wallet, and ledger changes when matching settlement fails", async () => {
    const state = installMatchingPool({
        taker: {
            id: "market-buy",
            tradingPairId: "pair-id",
            side: "BUY",
            orderType: "MARKET",
            status: "PENDING",
            quantity: "0.01",
            filledQuantity: "0",
            averageFillPrice: null,
            userId: "buyer",
        },
        maker: {
            id: "limit-sell",
            tradingPairId: "pair-id",
            side: "SELL",
            orderType: "LIMIT",
            status: "OPEN",
            price: "100",
            quantity: "0.01",
            filledQuantity: "0",
            averageFillPrice: null,
            userId: "seller",
        },
        marketBuyReserve: "0.50",
        wallets: [
            { id: "buyer-btc", userId: "buyer", assetId: "btc", availableBalance: "2", lockedBalance: "0" },
            { id: "buyer-usdt", userId: "buyer", assetId: "usdt", availableBalance: "3", lockedBalance: "0.50" },
            { id: "seller-btc", userId: "seller", assetId: "btc", availableBalance: "0", lockedBalance: "0.01" },
            { id: "seller-usdt", userId: "seller", assetId: "usdt", availableBalance: "0", lockedBalance: "0" },
        ],
        failOnLedgerEntryInsert: true,
    });

    await assert.rejects(
        matchOrder("market-buy"),
        /Injected ledger-entry failure/
    );

    assert.deepEqual(state.transactionCommands, ["BEGIN", "ROLLBACK"]);
    assert.equal(state.tradeRows.length, 0);
    assert.equal(state.ledgerEntries.length, 0);
    assert.equal(state.ledgerTransactions.length, 0);
    assert.equal(state.orders.get("market-buy").status, "PENDING");
    assert.deepEqual(
        state.wallets.map(({ id, availableBalance, lockedBalance }) => [
            id, availableBalance, lockedBalance,
        ]),
        [
            ["buyer-btc", "2", "0"],
            ["buyer-usdt", "3", "0.50"],
            ["seller-btc", "0", "0.01"],
            ["seller-usdt", "0", "0"],
        ]
    );
});

test("partially filled market sell releases unfilled base quantity", async () => {
    const state = installMatchingPool({
        taker: {
            id: "market-sell",
            tradingPairId: "pair-id",
            side: "SELL",
            orderType: "MARKET",
            status: "PENDING",
            quantity: "0.01",
            filledQuantity: "0",
            averageFillPrice: null,
            userId: "seller",
        },
        maker: {
            id: "limit-buy",
            tradingPairId: "pair-id",
            side: "BUY",
            orderType: "LIMIT",
            status: "OPEN",
            price: "50",
            quantity: "0.004",
            filledQuantity: "0",
            averageFillPrice: null,
            userId: "buyer",
        },
        marketBuyReserve: null,
        wallets: [
            { id: "buyer-btc", userId: "buyer", assetId: "btc", availableBalance: "0", lockedBalance: "0" },
            { id: "buyer-usdt", userId: "buyer", assetId: "usdt", availableBalance: "0", lockedBalance: "0.2" },
            { id: "seller-btc", userId: "seller", assetId: "btc", availableBalance: "0", lockedBalance: "0.01" },
            { id: "seller-usdt", userId: "seller", assetId: "usdt", availableBalance: "0", lockedBalance: "0" },
        ],
    });

    const order = await matchOrder("market-sell");

    assert.equal(order.status, "REJECTED");
    assert.equal(order.filledQuantity, "0.004");
    assert.deepEqual(state.wallets.map(({ id, availableBalance, lockedBalance }) => [
        id, availableBalance, lockedBalance,
    ]), [
        ["buyer-btc", "0.004", "0"],
        ["buyer-usdt", "0", "0"],
        ["seller-btc", "0.006", "0"],
        ["seller-usdt", "0.2", "0"],
    ]);
    assert.deepEqual(state.tradeRows.map(({ buyerFee, sellerFee }) => [
        buyerFee, sellerFee,
    ]), [[0, 0]]);
    const remainderEntries = state.ledgerEntries.filter(
        (entry) => entry.walletId === "seller-btc" && entry.amount === "0.006"
    );
    assert.deepEqual(remainderEntries.map(({ entryType, balanceAfter }) => [
        entryType, balanceAfter,
    ]), [["DEBIT", "0"], ["CREDIT", "0.006"]]);
});

test("credits the seller USDT wallet and records the matching trade credit", async () => {
    const state = installMatchingPool({
        taker: {
            id: "buyer-order",
            tradingPairId: "pair-id",
            side: "BUY",
            orderType: "LIMIT",
            status: "PENDING",
            price: "60",
            quantity: "0.005",
            filledQuantity: "0",
            averageFillPrice: null,
            userId: "buyer",
        },
        maker: {
            id: "seller-order",
            tradingPairId: "pair-id",
            side: "SELL",
            orderType: "LIMIT",
            status: "OPEN",
            price: "60",
            quantity: "0.005",
            filledQuantity: "0",
            averageFillPrice: null,
            userId: "seller",
        },
        marketBuyReserve: null,
        wallets: [
            { id: "buyer-btc", userId: "buyer", assetId: "btc", availableBalance: "0.01", lockedBalance: "0" },
            { id: "buyer-usdt", userId: "buyer", assetId: "usdt", availableBalance: "99.7", lockedBalance: "0.3" },
            { id: "seller-btc", userId: "seller", assetId: "btc", availableBalance: "0.08", lockedBalance: "0.005" },
            { id: "seller-usdt", userId: "seller", assetId: "usdt", availableBalance: "0", lockedBalance: "0" },
        ],
    });

    const order = await matchOrder("buyer-order");

    assert.equal(order.status, "FILLED");
    assert.deepEqual(
        state.wallets.find(({ id }) => id === "seller-usdt"),
        {
            id: "seller-usdt",
            userId: "seller",
            assetId: "usdt",
            availableBalance: "0.3",
            lockedBalance: "0",
        }
    );
    const sellerCredit = state.ledgerEntries.find(
        ({ walletId, entryType }) => walletId === "seller-usdt" && entryType === "CREDIT"
    );
    assert.deepEqual(
        [sellerCredit.amount, sellerCredit.balanceAfter],
        ["0.3", "0.3"]
    );
    assert.equal(
        state.ledgerTransactions.find(({ id }) => id === sellerCredit.transactionId).type,
        "TRADE"
    );
    assert.deepEqual(
        state.tradeRows.map(({ price, quantity, buyerFee, sellerFee }) => [
            price, quantity, buyerFee, sellerFee,
        ]),
        [["60", "0.005", 0, 0]]
    );
    assert.deepEqual(
        [state.orders.get("seller-order").filledQuantity, state.orders.get("seller-order").status],
        ["0.005", "FILLED"]
    );
});

test("settles partial seller fills and weights taker average across multiple makers", async () => {
    const state = installMatchingPool({
        taker: {
            id: "buyer-order",
            tradingPairId: "pair-id",
            side: "BUY",
            orderType: "LIMIT",
            status: "PENDING",
            price: "60",
            quantity: "0.01",
            filledQuantity: "0",
            averageFillPrice: null,
            userId: "buyer",
        },
        makers: [
            {
                id: "seller-order-one",
                tradingPairId: "pair-id",
                side: "SELL",
                orderType: "LIMIT",
                status: "OPEN",
                price: "50",
                quantity: "0.004",
                filledQuantity: "0",
                averageFillPrice: null,
                userId: "seller-one",
            },
            {
                id: "seller-order-two",
                tradingPairId: "pair-id",
                side: "SELL",
                orderType: "LIMIT",
                status: "OPEN",
                price: "60",
                quantity: "0.01",
                filledQuantity: "0",
                averageFillPrice: null,
                userId: "seller-two",
            },
        ],
        marketBuyReserve: null,
        wallets: [
            { id: "buyer-btc", userId: "buyer", assetId: "btc", availableBalance: "0", lockedBalance: "0" },
            { id: "buyer-usdt", userId: "buyer", assetId: "usdt", availableBalance: "0", lockedBalance: "0.6" },
            { id: "seller-one-btc", userId: "seller-one", assetId: "btc", availableBalance: "0", lockedBalance: "0.004" },
            { id: "seller-one-usdt", userId: "seller-one", assetId: "usdt", availableBalance: "0", lockedBalance: "0" },
            { id: "seller-two-btc", userId: "seller-two", assetId: "btc", availableBalance: "0", lockedBalance: "0.01" },
            { id: "seller-two-usdt", userId: "seller-two", assetId: "usdt", availableBalance: "0", lockedBalance: "0" },
        ],
    });

    const order = await matchOrder("buyer-order");

    assert.equal(order.status, "FILLED");
    assert.equal(order.filledQuantity, "0.01");
    assert.equal(order.averageFillPrice, "56");
    assert.deepEqual(
        [state.orders.get("seller-order-one").filledQuantity, state.orders.get("seller-order-one").status],
        ["0.004", "FILLED"]
    );
    assert.deepEqual(
        [state.orders.get("seller-order-two").filledQuantity, state.orders.get("seller-order-two").status],
        ["0.006", "PARTIALLY_FILLED"]
    );
    assert.equal(
        state.wallets.find(({ id }) => id === "seller-one-usdt").availableBalance,
        "0.2"
    );
    assert.equal(
        state.wallets.find(({ id }) => id === "seller-two-usdt").availableBalance,
        "0.36"
    );
});
