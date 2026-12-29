import Decimal from "decimal.js";
import pool from "../config/db.js";

Decimal.set({ precision: 40, rounding: Decimal.ROUND_DOWN });

export const parseAmount = (value, fieldName = "Amount") => {
    let amount;
    try {
        amount = new Decimal(String(value));
    } catch {
        const error = new Error(`${fieldName} must be a valid positive number`);
        error.statusCode = 400;
        throw error;
    }

    if (!amount.isFinite() || amount.lte(0)) {
        const error = new Error(`${fieldName} must be a positive number`);
        error.statusCode = 400;
        throw error;
    }
    return amount.toFixed();
};

export const requireIdempotencyKey = (value) => {
    if (typeof value !== "string" || !value.trim() || value.trim().length > 150) {
        const error = new Error("A valid idempotency key is required");
        error.statusCode = 400;
        throw error;
    }
    return value.trim();
};

export const acquireIdempotencyLock = async (client, scope, key) => {
    await client.query(
        `SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`,
        [scope, key]
    );
};

export const addLedgerTransaction = async (
    client,
    {
        type,
        referenceId = null,
        referenceType = null,
        idempotencyKey = null,
        description = null,
    }
) => {
    const existing = idempotencyKey
        ? await client.query(
            `
            SELECT id
            FROM "LedgerTransaction"
            WHERE "idempotencyKey" = $1
            `,
            [idempotencyKey]
        )
        : { rows: [] };

    if (existing.rows[0]) {
        return existing.rows[0].id;
    }

    const result = await client.query(
        `
        INSERT INTO "LedgerTransaction" (
            type,
            "referenceId",
            "referenceType",
            "idempotencyKey",
            description
        )
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id
        `,
        [type, referenceId, referenceType, idempotencyKey, description]
    );
    return result.rows[0].id;
};

export const addLedgerEntry = async (
    client,
    {
        transactionId,
        walletId,
        entryType,
        amount,
        balanceAfter,
    }
) => {
    const normalizedAmount = parseAmount(amount);
    const result = await client.query(
        `
        INSERT INTO "LedgerEntry" (
            "transactionId",
            "walletId",
            "entryType",
            amount,
            "balanceAfter"
        )
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id
        `,
        [
            transactionId,
            walletId,
            entryType,
            normalizedAmount,
            balanceAfter == null ? null : String(balanceAfter),
        ]
    );
    return result.rows[0];
};

export const assertLedgerBalances = async (client, transactionId) => {
    const result = await client.query(
        `
        SELECT
            COALESCE(SUM(amount) FILTER (WHERE "entryType" = 'CREDIT'), 0) AS credit,
            COALESCE(SUM(amount) FILTER (WHERE "entryType" = 'DEBIT'), 0) AS debit
        FROM "LedgerEntry"
        WHERE "transactionId" = $1
        `,
        [transactionId]
    );

    const { credit, debit } = result.rows[0];
    if (!new Decimal(String(credit)).eq(new Decimal(String(debit)))) {
        const error = new Error("Ledger transaction is not balanced");
        error.statusCode = 500;
        throw error;
    }
};

export { pool };
