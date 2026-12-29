import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import pool from "../src/config/db.js";
import { upsertTradingPair } from "../src/services/marketService.js";

class PairWriteClient {
    constructor({ duplicate = false } = {}) {
        this.duplicate = duplicate;
        this.insertValues = null;
        this.didRollback = false;
        this.didCommit = false;
    }

    async query(statement, values = []) {
        const sql = statement.replace(/\s+/g, " ").trim();
        if (sql === "BEGIN") return { rows: [], rowCount: 0 };
        if (sql === "COMMIT") {
            this.didCommit = true;
            return { rows: [], rowCount: 0 };
        }
        if (sql === "ROLLBACK") {
            this.didRollback = true;
            return { rows: [], rowCount: 0 };
        }
        if (sql.includes("pg_advisory_xact_lock")) {
            return { rows: [], rowCount: 1 };
        }
        if (sql.startsWith('SELECT id FROM "TradingPair"')) {
            return {
                rows: this.duplicate ? [{ id: "existing-pair" }] : [],
                rowCount: this.duplicate ? 1 : 0,
            };
        }
        if (sql.startsWith('INSERT INTO "TradingPair"')) {
            this.insertValues = values;
            return {
                rows: [{
                    symbol: values[0],
                    baseAssetId: values[1],
                    quoteAssetId: values[2],
                    pricePrecision: values[3],
                    quantityPrecision: values[4],
                    minimumOrderQuantity: values[5],
                    minimumOrderValue: values[6],
                    isActive: values[7],
                }],
                rowCount: 1,
            };
        }
        throw new Error(`Unexpected SQL in trading-pair test: ${sql}`);
    }

    release() {}
}

const originalConnect = pool.connect;
afterEach(() => {
    pool.connect = originalConnect;
});

test("creates a pair with all precision and minimum-order fields", async () => {
    const client = new PairWriteClient();
    pool.connect = () => client;

    const result = await upsertTradingPair({
        symbol: "ETHUSDT",
        baseAssetId: "base-asset",
        quoteAssetId: "quote-asset",
        minimumOrderQuantity: "0.001",
        minimumOrderValue: "10.5",
        pricePrecision: 4,
        quantityPrecision: 6,
        isActive: true,
    });

    assert.deepEqual(client.insertValues, [
        "ETHUSDT",
        "base-asset",
        "quote-asset",
        4,
        6,
        "0.001",
        "10.5",
        true,
    ]);
    assert.equal(result.minimumOrderQuantity, "0.001");
    assert.equal(result.minimumOrderValue, "10.5");
    assert.equal(result.pricePrecision, 4);
    assert.equal(result.quantityPrecision, 6);
    assert.equal(client.didCommit, true);
});

test("rejects a duplicate pair without inserting it", async () => {
    const client = new PairWriteClient({ duplicate: true });
    pool.connect = () => client;

    await assert.rejects(
        upsertTradingPair({
            symbol: "ETHUSDT",
            baseAssetId: "base-asset",
            quoteAssetId: "quote-asset",
            minimumOrderQuantity: "0.001",
            minimumOrderValue: "10",
        }),
        (error) => error.statusCode === 409
    );

    assert.equal(client.insertValues, null);
    assert.equal(client.didRollback, true);
});
