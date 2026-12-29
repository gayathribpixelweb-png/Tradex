import { createHash } from "node:crypto";
import Decimal from "decimal.js";
import pool from "../config/db.js";
import {
    acquireIdempotencyLock,
    parseAmount,
    requireIdempotencyKey,
    addLedgerTransaction,
    addLedgerEntry,
} from "./ledgerService.js";

const depositKey = (userId, idempotencyKey) =>
    `demo:deposit:${createHash("sha256").update(`${userId}:${idempotencyKey}`).digest("hex")}`;

const idempotencyConflict = () => {
    const error = new Error("This idempotency key was already used for a different deposit");
    error.statusCode = 409;
    return error;
};

export const createDeposit = async (userId, data) => {
    const amount = parseAmount(data.amount, "Deposit amount");
    const amountDecimal = new Decimal(amount);
    const requestKey = requireIdempotencyKey(data.idempotencyKey);
    const key = depositKey(userId, requestKey);
    const client = await pool.connect();

    try {
        await client.query("BEGIN");
        await acquireIdempotencyLock(client, "demo-deposit", `${userId}:${requestKey}`);

        const existingTransaction = await client.query(
            `
            SELECT "referenceId"
            FROM "LedgerTransaction"
            WHERE "idempotencyKey" = $1
              AND "referenceType" = 'Deposit'
            FOR UPDATE
            `,
            [key]
        );

        if (existingTransaction.rowCount > 0) {
            const existingResult = await client.query(
                `
                SELECT d.*, an."assetId"
                FROM "Deposit" d
                JOIN "AssetNetwork" an ON an.id = d."assetNetworkId"
                WHERE d.id = $1 AND d."userId" = $2
                FOR SHARE
                `,
                [existingTransaction.rows[0].referenceId, userId]
            );
            const existing = existingResult.rows[0];
            if (
                !existing ||
                existing.assetId !== data.assetId ||
                !new Decimal(String(existing.amount)).eq(amountDecimal)
            ) {
                throw idempotencyConflict();
            }

            await client.query("COMMIT");
            return { deposit: { ...existing, demo: true }, duplicate: true };
        }

        const networkResult = await client.query(
            `
            SELECT
                an.id,
                an."assetId",
                an."minimumDeposit"
            FROM "AssetNetwork" an
            JOIN "Asset" a ON a.id = an."assetId"
            JOIN "Network" n ON n.id = an."networkId"
            WHERE an."assetId" = $1
              AND a."isActive" = TRUE
              AND n."isActive" = TRUE
              AND an."depositEnabled" = TRUE
            ORDER BY CASE
                WHEN n."networkCode" = (upper(a.symbol) || '_SIM') THEN 0
                ELSE 1
            END, n."networkCode"
            LIMIT 1
            FOR SHARE OF an, a, n
            `,
            [data.assetId]
        );

        if (networkResult.rowCount === 0) {
            const error = new Error("Deposit asset or network is unavailable");
            error.statusCode = 404;
            throw error;
        }

        const network = networkResult.rows[0];
        if (amountDecimal.lt(new Decimal(String(network.minimumDeposit)))) {
            const error = new Error(
                `Minimum deposit is ${network.minimumDeposit}`
            );
            error.statusCode = 400;
            throw error;
        }

        await client.query(
            `
            INSERT INTO "Wallet" ("userId", "assetId")
            VALUES ($1, $2)
            ON CONFLICT ("userId", "assetId") DO NOTHING
            `,
            [userId, network.assetId]
        );

        const walletResult = await client.query(
            `
            SELECT id, "availableBalance"
            FROM "Wallet"
            WHERE "userId" = $1 AND "assetId" = $2
            FOR UPDATE
            `,
            [userId, network.assetId]
        );
        const wallet = walletResult.rows[0];
        if (!wallet) {
            throw new Error("Unable to create or locate the deposit wallet");
        }

        const depositResult = await client.query(
            `
            INSERT INTO "Deposit" (
                "userId",
                "walletId",
                "assetNetworkId",
                amount,
                "depositAddress",
                "transactionHash",
                confirmations,
                status
            )
            VALUES ($1, $2, $3, $4, NULL, NULL, 0, 'PENDING')
            RETURNING *
            `,
            [userId, wallet.id, network.id, amount]
        );
        const deposit = depositResult.rows[0];

        const transactionId = await addLedgerTransaction(client, {
            type: "DEPOSIT",
            referenceId: deposit.id,
            referenceType: "Deposit",
            idempotencyKey: key,
            description: "Demo simulated deposit credit",
        });

        const availableAfter = new Decimal(String(wallet.availableBalance))
            .plus(amountDecimal)
            .toFixed();

        await client.query(
            `
            UPDATE "Wallet"
            SET "availableBalance" = $1,
                "updatedAt" = CURRENT_TIMESTAMP
            WHERE id = $2
            `,
            [availableAfter, wallet.id]
        );

        await addLedgerEntry(client, {
            transactionId,
            walletId: wallet.id,
            entryType: "CREDIT",
            amount,
            balanceAfter: availableAfter,
        });

        const completedResult = await client.query(
            `
            UPDATE "Deposit"
            SET status = 'COMPLETED',
                "ledgerTransactionId" = $1,
                "updatedAt" = CURRENT_TIMESTAMP,
                "completedAt" = CURRENT_TIMESTAMP
            WHERE id = $2
            RETURNING *
            `,
            [transactionId, deposit.id]
        );

        await client.query("COMMIT");
        return { deposit: { ...completedResult.rows[0], demo: true }, duplicate: false };
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
};

export const listUserDeposits = async (userId) => {
    const result = await pool.query(
        `
        SELECT d.*, a.symbol, n."networkCode"
        FROM "Deposit" d
        JOIN "AssetNetwork" an ON an.id = d."assetNetworkId"
        JOIN "Asset" a ON a.id = an."assetId"
        JOIN "Network" n ON n.id = an."networkId"
        WHERE d."userId" = $1
        ORDER BY d."createdAt" DESC
        `,
        [userId]
    );
    return result.rows.map((deposit) => ({ ...deposit, demo: true }));
};

export const listAdminDeposits = async (limit = 50, offset = 0) => {
    const [countResult, depositsResult] = await Promise.all([
        pool.query(`SELECT COUNT(*)::int AS total FROM "Deposit"`),
        pool.query(
            `
            SELECT
                d.id,
                d."userId",
                u.email AS "userEmail",
                u.username AS "username",
                d.amount,
                d.status,
                d."createdAt",
                d."completedAt",
                a.symbol AS "assetSymbol",
                n.name AS "networkName",
                n."networkCode"
            FROM "Deposit" d
            JOIN "User" u ON u.id = d."userId"
            JOIN "AssetNetwork" an ON an.id = d."assetNetworkId"
            JOIN "Asset" a ON a.id = an."assetId"
            JOIN "Network" n ON n.id = an."networkId"
            ORDER BY d."createdAt" DESC
            LIMIT $1 OFFSET $2
            `,
            [limit, offset]
        ),
    ]);

    return {
        deposits: depositsResult.rows.map((deposit) => ({ ...deposit, demo: true })),
        total: countResult.rows[0].total,
    };
};
