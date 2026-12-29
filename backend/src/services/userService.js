import bcrypt from "bcrypt";
import pool from "../config/db.js";

const getUserById = async (userId) => {
    const result = await pool.query(
        `
        SELECT
            id,
            email,
            username,
            "firstName",
            "lastName",
            phone,
            country,
            role,
            status,
            "emailVerified",
            "twoFactorEnabled",
            "kycStatus",
            "lastLoginAt",
            "createdAt",
            "updatedAt"
        FROM "User"
        WHERE id = $1
        `,
        [userId]
    );

    if (result.rowCount === 0) {
        const error = new Error("User not found");
        error.statusCode = 404;
        throw error;
    }

    return result.rows[0];
};

export const getCurrentProfile = (userId) => getUserById(userId);

export const updateCurrentProfile = async (userId, data) => {
    const fields = [
        ["firstName", '"firstName"', data.firstName],
        ["lastName", '"lastName"', data.lastName],
        ["phone", "phone", data.phone],
        ["country", "country", data.country],
    ].filter(([name]) => Object.prototype.hasOwnProperty.call(data, name));

    if (fields.length === 0) {
        return getUserById(userId);
    }

    const setClauses = fields.map(([, column], index) =>
        `${column} = $${index + 1}`
    );
    const values = fields.map(([, , value]) => value);

    const result = await pool.query(
        `
        UPDATE "User"
        SET ${setClauses.join(", ")},
            "updatedAt" = CURRENT_TIMESTAMP
        WHERE id = $${values.length + 1}
        RETURNING
            id,
            email,
            username,
            "firstName",
            "lastName",
            phone,
            country,
            role,
            status,
            "emailVerified",
            "twoFactorEnabled",
            "kycStatus",
            "updatedAt"
        `,
        [...values, userId]
    );

    if (result.rowCount === 0) {
        const error = new Error("User not found");
        error.statusCode = 404;
        throw error;
    }

    return result.rows[0];
};

export const changeUserPassword = async (userId, currentPassword, newPassword) => {
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const result = await client.query(
            `
            SELECT "passwordHash"
            FROM "User"
            WHERE id = $1
            FOR UPDATE
            `,
            [userId]
        );

        if (result.rowCount === 0) {
            const error = new Error("User not found");
            error.statusCode = 404;
            throw error;
        }

        const passwordMatches = await bcrypt.compare(
            currentPassword,
            result.rows[0].passwordHash
        );

        if (!passwordMatches) {
            const error = new Error("Current password is incorrect");
            error.statusCode = 401;
            throw error;
        }

        const passwordHash = await bcrypt.hash(newPassword, 12);

        await client.query(
            `
            UPDATE "User"
            SET "passwordHash" = $1,
                "updatedAt" = CURRENT_TIMESTAMP
            WHERE id = $2
            `,
            [passwordHash, userId]
        );

        await client.query(
            `
            UPDATE "UserSession"
            SET "revokedAt" = CURRENT_TIMESTAMP
            WHERE "userId" = $1
              AND "revokedAt" IS NULL
            `,
            [userId]
        );

        await client.query(
            `
            INSERT INTO "AuditLog" (
                "actorUserId",
                "action",
                "entityType",
                "entityId",
                "details"
            )
            VALUES ($1, 'PASSWORD_CHANGED', 'User', $1, '{}'::jsonb)
            `,
            [userId]
        );

        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
};
