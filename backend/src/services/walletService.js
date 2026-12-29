import pool from "../config/db.js";

export const listUserWallets = async (userId) => {
    const result = await pool.query(
        `
        SELECT
            w.id,
            w."userId",
            w."assetId",
            a.symbol,
            a.name,
            a.decimals,
            w."availableBalance",
            w."lockedBalance",
            (w."availableBalance" + w."lockedBalance") AS "totalBalance",
            w."createdAt",
            w."updatedAt"
        FROM "Wallet" w
        JOIN "Asset" a ON a.id = w."assetId"
        WHERE w."userId" = $1
        ORDER BY a.symbol
        `,
        [userId]
    );
    return result.rows;
};

export const getUserWallet = async (userId, walletId) => {
    const result = await pool.query(
        `
        SELECT
            w.id,
            w."userId",
            w."assetId",
            a.symbol,
            a.name,
            a.decimals,
            w."availableBalance",
            w."lockedBalance",
            (w."availableBalance" + w."lockedBalance") AS "totalBalance",
            w."createdAt",
            w."updatedAt"
        FROM "Wallet" w
        JOIN "Asset" a ON a.id = w."assetId"
        WHERE w."userId" = $1 AND w.id = $2
        `,
        [userId, walletId]
    );
    return result.rows[0] || null;
};

export const getWalletTransactions = async (userId, walletId, limit = 50, offset = 0) => {
    const ownership = await pool.query(
        `SELECT id FROM "Wallet" WHERE id = $1 AND "userId" = $2`,
        [walletId, userId]
    );

    if (ownership.rowCount === 0) {
        return null;
    }

    const result = await pool.query(
        `
        SELECT
            le.id,
            le."transactionId",
            lt.type,
            lt."referenceId",
            lt."referenceType",
            lt."idempotencyKey",
            lt.description,
            le."entryType",
            le.amount,
            le."balanceAfter",
            le."createdAt"
        FROM "LedgerEntry" le
        JOIN "LedgerTransaction" lt ON lt.id = le."transactionId"
        WHERE le."walletId" = $1
        ORDER BY le."createdAt" DESC
        LIMIT $2 OFFSET $3
        `,
        [walletId, limit, offset]
    );

    return result.rows;
};
