import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import pool from "../src/config/db.js";
import { getPairCandles } from "../src/controllers/marketController.js";

const originalQuery = pool.query;

afterEach(() => {
    pool.query = originalQuery;
});

const createResponse = () => ({
    statusCode: 200,
    status(code) {
        this.statusCode = code;
        return this;
    },
    json(body) {
        this.body = body;
        return this;
    },
});

test("returns actual pair candles using the requested interval and bounded limit", async () => {
    const calls = [];
    pool.query = async (statement, values = []) => {
        const sql = statement.replace(/\s+/g, " ").trim();
        calls.push({ sql, values });

        if (sql.includes('FROM "TradingPair" tp')) {
            return { rows: [{ id: "pair-id", symbol: "BTCUSDT" }], rowCount: 1 };
        }
        if (sql.includes("WITH bucketed_trades AS")) {
            return {
                rows: [{
                    time: 1_767_000_000,
                    open: "100",
                    high: "110",
                    low: "95",
                    close: "105",
                    volume: "2.5",
                    tradeCount: 3,
                }],
                rowCount: 1,
            };
        }
        throw new Error(`Unexpected SQL in candle test: ${sql}`);
    };

    const response = createResponse();
    await getPairCandles(
        { params: { symbol: "BTCUSDT" }, query: { interval: "5m", limit: "2" } },
        response,
        (error) => { throw error; }
    );

    assert.equal(response.statusCode, 200);
    assert.equal(response.body.data.interval, "5m");
    assert.deepEqual(response.body.data.candles[0], {
        time: 1_767_000_000,
        open: "100",
        high: "110",
        low: "95",
        close: "105",
        volume: "2.5",
        tradeCount: 3,
    });
    assert.deepEqual(calls[1].values, ["pair-id", 300, 2]);
    assert.match(calls[1].sql, /INTERVAL '1 second'/);
    assert.match(
        calls[1].sql,
        /ARRAY_AGG\(price ORDER BY "executedAt" ASC, id ASC\)\)\[1\] AS open/
    );
    assert.match(
        calls[1].sql,
        /ARRAY_AGG\(price ORDER BY "executedAt" DESC, id DESC\)\)\[1\] AS close/
    );
    assert.match(calls[1].sql, /MAX\(price\) AS high/);
    assert.match(calls[1].sql, /MIN\(price\) AS low/);
    assert.match(calls[1].sql, /SUM\(quantity\) AS volume/);
});

test("rejects unsupported candle intervals without querying the database", async () => {
    let queryCount = 0;
    pool.query = async () => {
        queryCount += 1;
        return { rows: [], rowCount: 0 };
    };

    const response = createResponse();
    await getPairCandles(
        { params: { symbol: "BTCUSDT" }, query: { interval: "1w" } },
        response,
        (error) => { throw error; }
    );

    assert.equal(response.statusCode, 400);
    assert.equal(response.body.success, false);
    assert.equal(queryCount, 0);
});

test("rejects candle limits outside the supported range", async () => {
    let queryCount = 0;
    pool.query = async () => {
        queryCount += 1;
        return { rows: [], rowCount: 0 };
    };

    const response = createResponse();
    await getPairCandles(
        { params: { symbol: "BTCUSDT" }, query: { interval: "1h", limit: "501" } },
        response,
        (error) => { throw error; }
    );

    assert.equal(response.statusCode, 400);
    assert.equal(response.body.success, false);
    assert.equal(queryCount, 0);
});
