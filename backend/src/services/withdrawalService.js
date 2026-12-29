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

const withdrawalKey = (userId, idempotencyKey) =>
    `demo:withdrawal:${createHash("sha256").update(`${userId}:${idempotencyKey}`).digest("hex")}`;

const idempotencyConflict = () => {
    const error = new Error("This idempotency key was already used for a different withdrawal");
    error.statusCode = 409;
    return error;
};

export const createWithdrawal = async (userId, data) => {
    const amount = parseAmount(data.amount, "Withdrawal amount");
    const amountDecimal = new Decimal(amount);
    const requestKey = requireIdempotencyKey(data.idempotencyKey);
    const destinationAddress = "DEMO_SIMULATION";
    const fee = new Decimal(0);
    const key = withdrawalKey(userId, requestKey);
    const client = await pool.connect();

    try {
        await client.query("BEGIN");
        await acquireIdempotencyLock(
            client,
            "demo-withdrawal",
            `${userId}:${requestKey}`
        );

        const existingTransaction = await client.query(
            `
            SELECT "referenceId"
            FROM "LedgerTransaction"
            WHERE "idempotencyKey" = $1
              AND "referenceType" = 'Withdrawal'
            FOR UPDATE
            `,
            [key]
        );

        if (existingTransaction.rowCount > 0) {
            const existingResult = await client.query(
                `
                SELECT w.*, an."assetId"
                FROM "Withdrawal" w
                JOIN "AssetNetwork" an ON an.id = w."assetNetworkId"
                WHERE w.id = $1 AND w."userId" = $2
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
            return { withdrawal: { ...existing, demo: true }, duplicate: true };
        }

        const mappingResult = await client.query(
            `
            SELECT an.id, an."assetId"
            FROM "AssetNetwork" an
            JOIN "Asset" a ON a.id = an."assetId"
            JOIN "Network" n ON n.id = an."networkId"
            WHERE an."assetId" = $1
              AND a."isActive" = TRUE
            ORDER BY CASE
                WHEN n."networkCode" = (upper(a.symbol) || '_SIM') THEN 0
                ELSE 1
            END, n."networkCode"
            LIMIT 1
            FOR SHARE OF an, a, n
            `,
            [data.assetId]
        );

        if (mappingResult.rowCount === 0) {
            const error = new Error("No simulated asset mapping is configured for withdrawal");
            error.statusCode = 404;
            throw error;
        }

        const internalMapping = mappingResult.rows[0];
        const total = amountDecimal;
        const walletResult = await client.query(
            `
            SELECT id, "availableBalance", "lockedBalance"
            FROM "Wallet"
            WHERE "userId" = $1 AND "assetId" = $2
            FOR UPDATE
            `,
            [userId, internalMapping.assetId]
        );

        if (walletResult.rowCount === 0) {
            const error = new Error("Wallet not found");
            error.statusCode = 404;
            throw error;
        }

        const wallet = walletResult.rows[0];
        if (new Decimal(String(wallet.availableBalance)).lt(total)) {
            const error = new Error("Insufficient available balance");
            error.statusCode = 400;
            throw error;
        }

        const availableAfter = new Decimal(String(wallet.availableBalance))
            .minus(total)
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

        const transactionId = await addLedgerTransaction(client, {
            type: "WITHDRAWAL",
            referenceType: "Withdrawal",
            idempotencyKey: key,
            description: "Demo simulated withdrawal debit",
        });

        const withdrawalResult = await client.query(
            `
            INSERT INTO "Withdrawal" (
                "userId",
                "walletId",
                "assetNetworkId",
                amount,
                fee,
                "destinationAddress",
                status,
                "ledgerTransactionId"
            )
            VALUES ($1, $2, $3, $4, $5, $6, 'COMPLETED', $7)
            RETURNING *
            `,
            [
                userId,
                wallet.id,
                internalMapping.id,
                amount,
                fee.toFixed(),
                destinationAddress,
                transactionId,
            ]
        );
        const withdrawal = withdrawalResult.rows[0];

        await client.query(
            `
            UPDATE "LedgerTransaction"
            SET "referenceId" = $1
            WHERE id = $2
            `,
            [withdrawal.id, transactionId]
        );

        await addLedgerEntry(client, {
            transactionId,
            walletId: wallet.id,
            entryType: "DEBIT",
            amount: total.toFixed(),
            balanceAfter: availableAfter,
        });

        const completedResult = await client.query(
            `
            UPDATE "Withdrawal"
            SET "completedAt" = CURRENT_TIMESTAMP,
                "updatedAt" = CURRENT_TIMESTAMP
            WHERE id = $1
            RETURNING *
            `,
            [withdrawal.id]
        );

        await client.query("COMMIT");
        return { withdrawal: { ...completedResult.rows[0], demo: true }, duplicate: false };
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
};

export const listUserWithdrawals = async (userId) => {
    const result = await pool.query(
        `
        SELECT w.*, a.symbol, n."networkCode"
        FROM "Withdrawal" w
        JOIN "AssetNetwork" an ON an.id = w."assetNetworkId"
        JOIN "Asset" a ON a.id = an."assetId"
        JOIN "Network" n ON n.id = an."networkId"
        WHERE w."userId" = $1
        ORDER BY w."createdAt" DESC
        `,
        [userId]
    );
    return result.rows.map((withdrawal) => ({ ...withdrawal, demo: true }));
};

export const listAdminWithdrawals = async (limit = 50, offset = 0) => {
    const [countResult, withdrawalsResult] = await Promise.all([
        pool.query(`SELECT COUNT(*)::int AS total FROM "Withdrawal"`),
        pool.query(
            `
            SELECT
                w.id,
                w."userId",
                u.email AS "userEmail",
                u.username AS "username",
                w.amount,
                w.fee,
                w."destinationAddress",
                w.status,
                w."createdAt",
                w."completedAt",
                a.symbol AS "assetSymbol",
                n.name AS "networkName",
                n."networkCode"
            FROM "Withdrawal" w
            JOIN "User" u ON u.id = w."userId"
            JOIN "AssetNetwork" an ON an.id = w."assetNetworkId"
            JOIN "Asset" a ON a.id = an."assetId"
            JOIN "Network" n ON n.id = an."networkId"
            ORDER BY w."createdAt" DESC
            LIMIT $1 OFFSET $2
            `,
            [limit, offset]
        ),
    ]);

    return {
        withdrawals: withdrawalsResult.rows.map((withdrawal) => ({
            ...withdrawal,
            demo: true,
        })),
        total: countResult.rows[0].total,
    };
};
