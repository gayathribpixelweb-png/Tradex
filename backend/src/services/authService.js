
import pool from "../config/db.js";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import crypto from "node:crypto";

// Hash refresh token before storing or searching in PostgreSQL
const hashRefreshToken = (token) => {
    return crypto
        .createHash("sha256")
        .update(token)
        .digest("hex");
};

// Generate access token
const createAccessToken = (userId, role) => {
    if (!process.env.JWT_ACCESS_SECRET) {
        throw new Error("JWT_ACCESS_SECRET is not configured");
    }

    return jwt.sign(
        {
            userId,
            role,
        },
        process.env.JWT_ACCESS_SECRET,
        {
            expiresIn:
                process.env.JWT_ACCESS_EXPIRES_IN ||
                process.env.ACCESS_TOKEN_EXPIRES ||
                "15m",
        }
    );
};

// Calculate refresh token expiration
const getRefreshTokenExpiry = () => {
    const configuredDays = process.env.REFRESH_TOKEN_EXPIRES_DAYS;
    const configuredDuration = process.env.REFRESH_TOKEN_EXPIRES;
    let refreshDays = configuredDays ? Number(configuredDays) : null;

    if (refreshDays === null && configuredDuration) {
        const match = /^(\d+)([dhm])$/i.exec(configuredDuration.trim());
        if (match) {
            const value = Number(match[1]);
            refreshDays =
                match[2].toLowerCase() === "d"
                    ? value
                    : match[2].toLowerCase() === "h"
                        ? value / 24
                        : value / (24 * 60);
        }
    }

    if (refreshDays === null) {
        refreshDays = 30;
    }

    if (!Number.isFinite(refreshDays) || refreshDays < 1) {
        throw new Error(
            "Refresh token expiration must be a positive duration"
        );
    }

    return new Date(
        Date.now() + refreshDays * 24 * 60 * 60 * 1000
    );
};

// Generate a secure random refresh token
const generateRefreshToken = () => {
    return crypto.randomBytes(64).toString("hex");
};

// ==========================================
// USER LOGIN
// ==========================================

export const loginUser = async (loginData, req) => {
    const { identifier, password } = loginData;

    const normalizedIdentifier = identifier.trim().toLowerCase();

    const result = await pool.query(
        `
        SELECT
            id,
            email,
            username,
            "passwordHash",
            "firstName",
            "lastName",
            role,
            status,
            "emailVerified",
            "kycStatus"
        FROM "User"
        WHERE email = $1 OR username = $1
        LIMIT 1
        `,
        [normalizedIdentifier]
    );

    const user = result.rows[0];

    if (!user) {
        const error = new Error(
            "Invalid email/username or password"
        );
        error.statusCode = 401;
        throw error;
    }

    const passwordMatch = await bcrypt.compare(
        password,
        user.passwordHash
    );

    if (!passwordMatch) {
        const error = new Error(
            "Invalid email/username or password"
        );
        error.statusCode = 401;
        throw error;
    }

    if (
        user.status === "SUSPENDED" ||
        user.status === "BANNED"
    ) {
        const error = new Error(
            "Your account is currently unavailable"
        );
        error.statusCode = 403;
        throw error;
    }

    // Create access token
    const accessToken = createAccessToken(
        user.id,
        user.role
    );

    // Create refresh token
    const refreshToken = generateRefreshToken();

    // Store only hashed refresh token
    const refreshTokenHash = hashRefreshToken(refreshToken);

    const expiresAt = getRefreshTokenExpiry();

    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        await client.query(
            `
            INSERT INTO "UserSession" (
                "userId",
                "refreshToken",
                "ipAddress",
                "userAgent",
                "expiresAt"
            )
            VALUES ($1, $2, $3, $4, $5)
            `,
            [
                user.id,
                refreshTokenHash,
                req.ip,
                req.get("user-agent") || null,
                expiresAt,
            ]
        );

        await client.query(
            `
            UPDATE "User"
            SET
                "lastLoginAt" = CURRENT_TIMESTAMP,
                "lastLoginIp" = $2,
                "updatedAt" = CURRENT_TIMESTAMP
            WHERE id = $1
            `,
            [user.id, req.ip]
        );

        await client.query("COMMIT");

    } catch (error) {
        await client.query("ROLLBACK");
        throw error;

    } finally {
        client.release();
    }

    // Remove password hash
    const {
        passwordHash,
        ...safeUser
    } = user;

    return {
        user: safeUser,
        accessToken,
        refreshToken,
        refreshTokenExpiresAt: expiresAt,
    };
};

// ==========================================
// REFRESH ACCESS TOKEN
// ==========================================

export const refreshUserSession = async (refreshToken) => {
    if (!refreshToken) {
        const error = new Error("Refresh token is required");
        error.statusCode = 401;
        throw error;
    }

    const refreshTokenHash = hashRefreshToken(refreshToken);

    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        // Find and lock the current session
        const result = await client.query(
            `
            SELECT
                s.id AS "sessionId",
                s."userId",
                s."expiresAt",
                s."revokedAt",
                u.role,
                u.status
            FROM "UserSession" s
            JOIN "User" u ON u.id = s."userId"
            WHERE s."refreshToken" = $1
            FOR UPDATE OF s
            `,
            [refreshTokenHash]
        );

        const session = result.rows[0];

        if (
            !session ||
            session.revokedAt ||
            new Date(session.expiresAt) <= new Date()
        ) {
            const error = new Error(
                "Invalid or expired refresh token"
            );
            error.statusCode = 401;
            throw error;
        }

        if (
            session.status === "SUSPENDED" ||
            session.status === "BANNED"
        ) {
            const error = new Error(
                "Your account is currently unavailable"
            );
            error.statusCode = 403;
            throw error;
        }

        // Generate a replacement refresh token
        const newRefreshToken = generateRefreshToken();

        const newRefreshTokenHash = hashRefreshToken(
            newRefreshToken
        );

        const newExpiresAt = getRefreshTokenExpiry();

        // Replace the old token hash
        await client.query(
            `
            UPDATE "UserSession"
            SET
                "refreshToken" = $1,
                "expiresAt" = $2
            WHERE id = $3
            `,
            [
                newRefreshTokenHash,
                newExpiresAt,
                session.sessionId,
            ]
        );

        // Generate new access token
        const accessToken = createAccessToken(
            session.userId,
            session.role
        );

        await client.query("COMMIT");

        return {
            accessToken,
            refreshToken: newRefreshToken,
            refreshTokenExpiresAt: newExpiresAt,
        };

    } catch (error) {
        await client.query("ROLLBACK");
        throw error;

    } finally {
        client.release();
    }
};

// ==========================================
// USER LOGOUT
// ==========================================

export const logoutUser = async (refreshToken) => {
    if (!refreshToken) {
        return;
    }

    const refreshTokenHash = hashRefreshToken(refreshToken);

    await pool.query(
        `
        UPDATE "UserSession"
        SET "revokedAt" = CURRENT_TIMESTAMP
        WHERE "refreshToken" = $1
          AND "revokedAt" IS NULL
        `,
        [refreshTokenHash]
    );
};
