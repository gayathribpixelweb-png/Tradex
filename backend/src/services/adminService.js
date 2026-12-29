import pool from "../config/db.js";

export const listUsers = async (limit = 100, offset = 0) => {
    const result = await pool.query(
        `
        SELECT
            id, email, username, "firstName", "lastName",
            role, status, "emailVerified", "kycStatus",
            "lastLoginAt", "createdAt", "updatedAt"
        FROM "User"
        ORDER BY "createdAt" DESC
        LIMIT $1 OFFSET $2
        `,
        [limit, offset]
    );
    return result.rows;
};

export const updateUserStatus = async (adminId, userId, status) => {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        if (adminId === userId) {
            const error = new Error("You cannot change your own account status");
            error.statusCode = 403;
            throw error;
        }
        const result = await client.query(
            `
            UPDATE "User"
            SET status = $1,
                "updatedAt" = CURRENT_TIMESTAMP
            WHERE id = $2
            RETURNING id, email, username, role, status, "kycStatus"
            `,
            [status, userId]
        );
        if (result.rowCount === 0) {
            const error = new Error("User not found");
            error.statusCode = 404;
            throw error;
        }
        await client.query(
            `
            INSERT INTO "AuditLog" (
                "actorUserId", action, "entityType", "entityId", details
            )
            VALUES ($1, 'USER_STATUS_UPDATED', 'User', $2, $3)
            `,
            [adminId, userId, JSON.stringify({ status })]
        );
        await client.query("COMMIT");
        return result.rows[0];
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
};

export const listAuditLogs = async (limit = 100, offset = 0) => {
    const result = await pool.query(
        `
        SELECT
            al.*,
            u.email AS "actorEmail",
            u.username AS "actorUsername"
        FROM "AuditLog" al
        LEFT JOIN "User" u ON u.id = al."actorUserId"
        ORDER BY al."createdAt" DESC
        LIMIT $1 OFFSET $2
        `,
        [limit, offset]
    );
    return result.rows;
};
