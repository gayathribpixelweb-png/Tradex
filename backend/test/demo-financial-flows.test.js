import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import pool from "../src/config/db.js";
import { createDeposit } from "../src/services/depositService.js";
import { createWithdrawal } from "../src/services/withdrawalService.js";
import { requireApprovedKyc } from "../src/middleware/authMiddleware.js";

class LockManager {
    locks = new Map();

    async acquire(key) {
        let lock = this.locks.get(key);
        if (!lock) {
            lock = { tail: Promise.resolve() };
            this.locks.set(key, lock);
        }

        const previous = lock.tail;
        let unlock;
        const current = new Promise((resolve) => {
            unlock = resolve;
        });
        lock.tail = previous.then(() => current);
        await previous;
        return unlock;
    }
}

class MemoryDatabase {
    state = {
        wallets: new Map(),
        deposits: [],
        withdrawals: [],
        ledgerTransactions: [],
        ledgerEntries: [],
    };
    locks = new LockManager();
    nextId = 1;
    connectCount = 0;
    failOnLedgerEntry = false;
    network = {
        id: "asset-network-1",
        assetId: "asset-1",
        minimumDeposit: "0.01",
        minimumWithdrawal: "0.01",
        withdrawalFee: "0.25",
    };

    async connect() {
        this.connectCount += 1;
        return new MemoryClient(this);
    }

    id(prefix) {
        return `${prefix}-${this.nextId++}`;
    }
}

class MemoryClient {
    constructor(database) {
        this.database = database;
        this.pending = null;
        this.releases = [];
        this.lockKeys = new Set();
    }

    async lock(key) {
        if (this.lockKeys.has(key)) return;
        this.lockKeys.add(key);
        this.releases.push(await this.database.locks.acquire(key));
    }

    walletKey(userId, assetId) {
        return `${userId}:${assetId}`;
    }

    getWallet(key) {
        return this.pending?.wallet?.key === key
            ? this.pending.wallet.value
            : this.database.state.wallets.get(key);
    }

    getLedgerTransactions() {
        return [
            ...this.database.state.ledgerTransactions,
            ...(this.pending?.ledgerTransactions || []),
        ];
    }

    finish() {
        for (const release of this.releases.splice(0)) release();
        this.lockKeys.clear();
    }

    async query(statement, values = []) {
        const sql = statement.replace(/\s+/g, " ").trim();

        if (sql === "BEGIN") {
            this.pending = {
                wallet: null,
                deposits: [],
                withdrawals: [],
                ledgerTransactions: [],
                ledgerEntries: [],
            };
            return { rows: [], rowCount: 0 };
        }
        if (sql === "COMMIT") {
            if (this.pending.wallet) {
                this.database.state.wallets.set(
                    this.pending.wallet.key,
                    this.pending.wallet.value
                );
            }
            this.database.state.deposits.push(...this.pending.deposits);
            this.database.state.withdrawals.push(...this.pending.withdrawals);
            this.database.state.ledgerTransactions.push(...this.pending.ledgerTransactions);
            this.database.state.ledgerEntries.push(...this.pending.ledgerEntries);
            this.pending = null;
            this.finish();
            return { rows: [], rowCount: 0 };
        }
        if (sql === "ROLLBACK") {
            this.pending = null;
            this.finish();
            return { rows: [], rowCount: 0 };
        }
        if (sql.includes("pg_advisory_xact_lock")) {
            await this.lock(`idempotency:${values[0]}:${values[1]}`);
            return { rows: [], rowCount: 1 };
        }
        if (sql.startsWith('SELECT "referenceId" FROM "LedgerTransaction"')) {
            const transaction = this.getLedgerTransactions().find(
                (item) => item.idempotencyKey === values[0]
            );
            return { rows: transaction ? [{ referenceId: transaction.referenceId }] : [], rowCount: transaction ? 1 : 0 };
        }
        if (sql.startsWith('SELECT id FROM "LedgerTransaction"')) {
            const transaction = this.getLedgerTransactions().find(
                (item) => item.idempotencyKey === values[0]
            );
            return { rows: transaction ? [{ id: transaction.id }] : [], rowCount: transaction ? 1 : 0 };
        }
        if (sql.startsWith('SELECT an.id, an."assetId"')) {
            return { rows: [{ ...this.database.network }], rowCount: 1 };
        }
        if (sql.startsWith('INSERT INTO "Wallet"')) {
            const key = this.walletKey(values[0], values[1]);
            await this.lock(`wallet:${key}`);
            if (!this.getWallet(key)) {
                this.pending.wallet = {
                    key,
                    value: {
                        id: this.database.id("wallet"),
                        userId: values[0],
                        assetId: values[1],
                        availableBalance: "0",
                        lockedBalance: "0",
                    },
                };
            }
            return { rows: [], rowCount: 1 };
        }
        if (sql.startsWith('SELECT id, "availableBalance"')) {
            const key = this.walletKey(values[0], values[1]);
            await this.lock(`wallet:${key}`);
            const wallet = this.getWallet(key);
            return { rows: wallet ? [{ id: wallet.id, availableBalance: wallet.availableBalance, lockedBalance: wallet.lockedBalance }] : [], rowCount: wallet ? 1 : 0 };
        }
        if (sql.startsWith('SELECT id, "availableBalance", "lockedBalance"')) {
            const key = this.walletKey(values[0], values[1]);
            await this.lock(`wallet:${key}`);
            const wallet = this.getWallet(key);
            return { rows: wallet ? [{ ...wallet }] : [], rowCount: wallet ? 1 : 0 };
        }
        if (sql.startsWith('SELECT d.*, an."assetId" FROM "Deposit"')) {
            const deposit = [
                ...this.database.state.deposits,
                ...(this.pending?.deposits || []),
            ].find((item) => item.id === values[0] && item.userId === values[1]);
            return {
                rows: deposit
                    ? [{ ...deposit, assetId: this.database.network.assetId }]
                    : [],
                rowCount: deposit ? 1 : 0,
            };
        }
        if (sql.startsWith('SELECT w.*, an."assetId" FROM "Withdrawal"')) {
            const withdrawal = [
                ...this.database.state.withdrawals,
                ...(this.pending?.withdrawals || []),
            ].find((item) => item.id === values[0] && item.userId === values[1]);
            return {
                rows: withdrawal
                    ? [{ ...withdrawal, assetId: this.database.network.assetId }]
                    : [],
                rowCount: withdrawal ? 1 : 0,
            };
        }
        if (sql.startsWith('INSERT INTO "Deposit"')) {
            const deposit = {
                id: this.database.id("deposit"),
                userId: values[0],
                walletId: values[1],
                assetNetworkId: values[2],
                amount: values[3],
                status: "PENDING",
                confirmations: 0,
            };
            this.pending.deposits.push(deposit);
            return { rows: [{ ...deposit }], rowCount: 1 };
        }
        if (sql.startsWith('INSERT INTO "LedgerTransaction"')) {
            const transaction = {
                id: this.database.id("ledger"),
                type: values[0],
                referenceId: values[1],
                referenceType: values[2],
                idempotencyKey: values[3],
                description: values[4],
            };
            this.pending.ledgerTransactions.push(transaction);
            return { rows: [{ id: transaction.id }], rowCount: 1 };
        }
        if (sql.startsWith('UPDATE "Wallet"')) {
            const id = values[values.length - 1];
            const wallet = [...this.database.state.wallets.values(), this.pending.wallet?.value]
                .find((item) => item?.id === id);
            if (!wallet) return { rows: [], rowCount: 0 };
            this.pending.wallet = {
                key: this.walletKey(wallet.userId, wallet.assetId),
                value: {
                    ...wallet,
                    availableBalance: values[0],
                    ...(values.length === 3 ? { lockedBalance: values[1] } : {}),
                },
            };
            return { rows: [], rowCount: 1 };
        }
        if (sql.startsWith('INSERT INTO "LedgerEntry"')) {
            if (this.database.failOnLedgerEntry) {
                throw new Error("Injected ledger write failure");
            }
            const entry = {
                id: this.database.id("entry"),
                transactionId: values[0],
                walletId: values[1],
                entryType: values[2],
                amount: values[3],
                balanceAfter: values[4],
            };
            this.pending.ledgerEntries.push(entry);
            return { rows: [{ id: entry.id }], rowCount: 1 };
        }
        if (sql.startsWith('UPDATE "Deposit"')) {
            const deposit = this.pending.deposits.find((item) => item.id === values[1]);
            if (!deposit) return { rows: [], rowCount: 0 };
            Object.assign(deposit, {
                status: "COMPLETED",
                ledgerTransactionId: values[0],
                completedAt: new Date().toISOString(),
            });
            return { rows: [{ ...deposit }], rowCount: 1 };
        }
        if (sql.startsWith('INSERT INTO "Withdrawal"')) {
            const withdrawal = {
                id: this.database.id("withdrawal"),
                userId: values[0],
                walletId: values[1],
                assetNetworkId: values[2],
                amount: values[3],
                fee: values[4],
                destinationAddress: values[5],
                status: "COMPLETED",
                ledgerTransactionId: values[6],
            };
            this.pending.withdrawals.push(withdrawal);
            return { rows: [{ ...withdrawal }], rowCount: 1 };
        }
        if (sql.startsWith('UPDATE "LedgerTransaction"')) {
            const transaction = this.pending.ledgerTransactions.find((item) => item.id === values[1]);
            if (!transaction) return { rows: [], rowCount: 0 };
            transaction.referenceId = values[0];
            return { rows: [], rowCount: 1 };
        }
        if (sql.startsWith('UPDATE "Withdrawal"')) {
            const withdrawal = this.pending.withdrawals.find((item) => item.id === values[0]);
            if (!withdrawal) return { rows: [], rowCount: 0 };
            withdrawal.completedAt = new Date().toISOString();
            return { rows: [{ ...withdrawal }], rowCount: 1 };
        }

        throw new Error(`Unexpected SQL in financial-flow test: ${sql}`);
    }

    release() {}
}

const originalConnect = pool.connect;
let database;

beforeEach(() => {
    database = new MemoryDatabase();
    database.state.wallets.set("user-1:asset-1", {
        id: "wallet-1",
        userId: "user-1",
        assetId: "asset-1",
        availableBalance: "10",
        lockedBalance: "2",
    });
    pool.connect = () => database.connect();
});

afterEach(() => {
    pool.connect = originalConnect;
});

test("credits a simulated deposit atomically with a credit ledger entry", async () => {
    const result = await createDeposit("user-1", {
        assetId: "asset-1",
        amount: "1.25000000",
        idempotencyKey: "deposit-key-1",
    });

    assert.equal(result.deposit.status, "COMPLETED");
    assert.equal(result.deposit.demo, true);
    assert.equal(database.state.wallets.get("user-1:asset-1").availableBalance, "11.25");
    assert.equal(database.state.wallets.get("user-1:asset-1").lockedBalance, "2");
    assert.equal(database.state.ledgerEntries.length, 1);
    assert.equal(database.state.ledgerEntries[0].entryType, "CREDIT");
    assert.equal(database.state.ledgerEntries[0].amount, "1.25");
});

test("replays the same deposit idempotency key without crediting twice", async () => {
    const request = {
        assetId: "asset-1",
        amount: "1",
        idempotencyKey: "deposit-retry",
    };

    const first = await createDeposit("user-1", request);
    const replay = await createDeposit("user-1", request);

    assert.equal(first.duplicate, false);
    assert.equal(replay.duplicate, true);
    assert.equal(database.state.deposits.length, 1);
    assert.equal(database.state.ledgerEntries.length, 1);
    assert.equal(database.state.wallets.get("user-1:asset-1").availableBalance, "11");
});

test("serializes concurrent retries that share a deposit idempotency key", async () => {
    const request = {
        assetId: "asset-1",
        amount: "1",
        idempotencyKey: "deposit-concurrent-retry",
    };

    const results = await Promise.all([
        createDeposit("user-1", request),
        createDeposit("user-1", request),
    ]);

    assert.equal(results.filter((result) => result.duplicate).length, 1);
    assert.equal(database.state.deposits.length, 1);
    assert.equal(database.state.ledgerEntries.length, 1);
    assert.equal(database.state.wallets.get("user-1:asset-1").availableBalance, "11");
});

test("rejects reusing a deposit idempotency key with a different payload", async () => {
    const key = "deposit-payload-conflict";
    await createDeposit("user-1", {
        assetId: "asset-1",
        amount: "1",
        idempotencyKey: key,
    });

    await assert.rejects(
        createDeposit("user-1", {
            assetId: "asset-1",
            amount: "2",
            idempotencyKey: key,
        }),
        (error) => error.statusCode === 409
    );
    assert.equal(database.state.wallets.get("user-1:asset-1").availableBalance, "11");
    assert.equal(database.state.deposits.length, 1);
});

test("rejects invalid and below-minimum deposit amounts without a database connection", async () => {
    await assert.rejects(
        createDeposit("user-1", {
            assetId: "asset-1",
            amount: "not-a-number",
            idempotencyKey: "bad-amount",
        }),
        (error) => error.statusCode === 400
    );
    assert.equal(database.connectCount, 0);

    await assert.rejects(
        createDeposit("user-1", {
            assetId: "asset-1",
            amount: "0.001",
            idempotencyKey: "below-minimum",
        }),
        (error) => error.statusCode === 400
    );
    assert.equal(database.state.deposits.length, 0);
    assert.equal(database.state.ledgerEntries.length, 0);
});

test("rolls back a deposit when ledger insertion fails", async () => {
    database.failOnLedgerEntry = true;

    await assert.rejects(
        createDeposit("user-1", {
            assetId: "asset-1",
            amount: "1",
            idempotencyKey: "deposit-failure",
        }),
        /Injected ledger write failure/
    );

    assert.equal(database.state.wallets.get("user-1:asset-1").availableBalance, "10");
    assert.equal(database.state.deposits.length, 0);
    assert.equal(database.state.ledgerTransactions.length, 0);
    assert.equal(database.state.ledgerEntries.length, 0);
});

test("completes simulated withdrawals with no fee or destination input", async () => {
    const result = await createWithdrawal("user-1", {
        assetId: "asset-1",
        amount: "2.5",
        idempotencyKey: "withdraw-key-1",
    });

    assert.equal(result.withdrawal.status, "COMPLETED");
    assert.equal(result.withdrawal.demo, true);
    assert.equal(result.withdrawal.fee, "0");
    assert.equal(result.withdrawal.destinationAddress, "DEMO_SIMULATION");
    assert.equal(database.state.wallets.get("user-1:asset-1").availableBalance, "7.5");
    assert.equal(database.state.wallets.get("user-1:asset-1").lockedBalance, "2");
    assert.equal(database.state.ledgerEntries.length, 1);
    assert.equal(database.state.ledgerEntries[0].entryType, "DEBIT");
    assert.equal(database.state.ledgerEntries[0].amount, "2.5");
});

test("rejects insufficient or invalid withdrawals without changing balances", async () => {
    await assert.rejects(
        createWithdrawal("user-1", {
            assetId: "asset-1",
            amount: "10.01",
            idempotencyKey: "insufficient",
        }),
        (error) => error.statusCode === 400
    );
    await assert.rejects(
        createWithdrawal("user-1", {
            assetId: "asset-1",
            amount: "-1",
            idempotencyKey: "negative",
        }),
        (error) => error.statusCode === 400
    );

    assert.equal(database.state.wallets.get("user-1:asset-1").availableBalance, "10");
    assert.equal(database.state.withdrawals.length, 0);
    assert.equal(database.state.ledgerEntries.length, 0);
});

test("returns the original withdrawal for an idempotent retry", async () => {
    const request = {
        assetId: "asset-1",
        amount: "1",
        idempotencyKey: "withdraw-retry",
    };

    const first = await createWithdrawal("user-1", request);
    const replay = await createWithdrawal("user-1", request);

    assert.equal(first.duplicate, false);
    assert.equal(replay.duplicate, true);
    assert.equal(database.state.withdrawals.length, 1);
    assert.equal(database.state.ledgerEntries.length, 1);
    assert.equal(database.state.wallets.get("user-1:asset-1").availableBalance, "9");
});

test("rejects reusing a withdrawal idempotency key with a different payload", async () => {
    const request = {
        assetId: "asset-1",
        amount: "1",
        idempotencyKey: "withdraw-payload-conflict",
    };
    await createWithdrawal("user-1", request);

    await assert.rejects(
        createWithdrawal("user-1", {
            ...request,
            amount: "2",
        }),
        (error) => error.statusCode === 409
    );

    assert.equal(database.state.withdrawals.length, 1);
    assert.equal(database.state.wallets.get("user-1:asset-1").availableBalance, "9");
});

test("row-locks concurrent withdrawals so available balance cannot go negative", async () => {
    const results = await Promise.allSettled([
        createWithdrawal("user-1", {
            assetId: "asset-1",
            amount: "6",
            idempotencyKey: "concurrent-a",
        }),
        createWithdrawal("user-1", {
            assetId: "asset-1",
            amount: "6",
            idempotencyKey: "concurrent-b",
        }),
    ]);

    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(results.filter((result) => result.status === "rejected").length, 1);
    assert.equal(database.state.withdrawals.length, 1);
    assert.equal(database.state.wallets.get("user-1:asset-1").availableBalance, "4");
    assert.ok(Number(database.state.wallets.get("user-1:asset-1").availableBalance) >= 0);
});

test("does not commit withdrawal balance changes if ledger insertion fails", async () => {
    database.failOnLedgerEntry = true;

    await assert.rejects(
        createWithdrawal("user-1", {
            assetId: "asset-1",
            amount: "1",
            idempotencyKey: "withdraw-failure",
        }),
        /Injected ledger write failure/
    );

    assert.equal(database.state.wallets.get("user-1:asset-1").availableBalance, "10");
    assert.equal(database.state.withdrawals.length, 0);
    assert.equal(database.state.ledgerTransactions.length, 0);
    assert.equal(database.state.ledgerEntries.length, 0);
});

test("keeps the approved-KYC requirement for users", () => {
    let responseStatus;
    let responseBody;
    let nextCalled = false;
    const response = {
        status(status) {
            responseStatus = status;
            return this;
        },
        json(body) {
            responseBody = body;
            return this;
        },
    };

    requireApprovedKyc(
        { user: { role: "USER", kycStatus: "PENDING" } },
        response,
        () => { nextCalled = true; }
    );

    assert.equal(responseStatus, 403);
    assert.equal(responseBody.code, "KYC_REQUIRED");
    assert.equal(nextCalled, false);

    requireApprovedKyc(
        { user: { role: "USER", kycStatus: "APPROVED" } },
        response,
        () => { nextCalled = true; }
    );
    assert.equal(nextCalled, true);
});
