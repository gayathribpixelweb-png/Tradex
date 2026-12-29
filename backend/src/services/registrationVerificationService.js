import bcrypt from "bcrypt";
import crypto from "node:crypto";
import pool from "../config/db.js";
import { sendVerificationEmail } from "./emailService.js";

const OTP_LIFETIME_MS = 5 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;

const createError = (message, statusCode) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
};

const getOtpSecret = () => {
    const secret = process.env.EMAIL_OTP_SECRET;
    if (!secret || Buffer.byteLength(secret, "utf8") < 32) {
        throw createError(
            "EMAIL_OTP_SECRET must contain at least 32 bytes",
            503
        );
    }
    return secret;
};

const hashOtp = (registrationId, email, otp) =>
    crypto
        .createHmac("sha256", getOtpSecret())
        .update(`${registrationId}:${email}:${otp}`)
        .digest("hex");

const generateOtp = () =>
    crypto.randomInt(100000, 1000000).toString();

const safeEqual = (first, second) => {
    const firstBuffer = Buffer.from(first, "hex");
    const secondBuffer = Buffer.from(second, "hex");
    return firstBuffer.length === secondBuffer.length
        && crypto.timingSafeEqual(firstBuffer, secondBuffer);
};

const isCoolingDown = (lastSentAt) =>
    Date.now() - new Date(lastSentAt).getTime() < OTP_RESEND_COOLDOWN_MS;

const verificationResponse = (registrationId, email, expiresAt) => ({
    registrationId,
    email,
    expiresAt: new Date(expiresAt).toISOString(),
    resendAvailableAt: new Date(Date.now() + OTP_RESEND_COOLDOWN_MS).toISOString(),
});

export const startRegistrationVerification = async (
    registrationData,
    sendEmail = sendVerificationEmail
) => {
    const email = registrationData.email.trim().toLowerCase();
    const username = registrationData.username.trim().toLowerCase();
    const passwordHash = await bcrypt.hash(registrationData.password, 12);
    const client = await pool.connect();

    try {
        await client.query("BEGIN");
        await client.query(
            `DELETE FROM "PendingRegistration" WHERE "expiresAt" <= CURRENT_TIMESTAMP`
        );
        const existingUser = await client.query(
            `SELECT id FROM "User" WHERE email = $1 OR username = $2 LIMIT 1`,
            [email, username]
        );

        if (existingUser.rowCount > 0) {
            await client.query("ROLLBACK");
            return verificationResponse(
                crypto.randomUUID(),
                email,
                Date.now() + OTP_LIFETIME_MS
            );
        }

        const pending = await client.query(
            `
            SELECT id, "lastSentAt"
            FROM "PendingRegistration"
            WHERE email = $1
            FOR UPDATE
            `,
            [email]
        );
        if (pending.rowCount > 0 && isCoolingDown(pending.rows[0].lastSentAt)) {
            throw createError("Please wait before requesting another code", 429);
        }

        const registrationId = pending.rows[0]?.id || crypto.randomUUID();
        const otp = generateOtp();
        const otpHash = hashOtp(registrationId, email, otp);
        const expiresAt = new Date(Date.now() + OTP_LIFETIME_MS);

        if (pending.rowCount > 0) {
            await client.query(
                `
                UPDATE "PendingRegistration"
                SET username = $1,
                    "passwordHash" = $2,
                    "firstName" = $3,
                    "lastName" = $4,
                    "otpHash" = $5,
                    "expiresAt" = $6,
                    attempts = 0,
                    "lastSentAt" = CURRENT_TIMESTAMP,
                    "updatedAt" = CURRENT_TIMESTAMP
                WHERE id = $7
                `,
                [
                    username,
                    passwordHash,
                    registrationData.firstName?.trim() || null,
                    registrationData.lastName?.trim() || null,
                    otpHash,
                    expiresAt,
                    registrationId,
                ]
            );
        } else {
            await client.query(
                `
                INSERT INTO "PendingRegistration" (
                    id, email, username, "passwordHash", "firstName", "lastName",
                    "otpHash", "expiresAt", attempts, "lastSentAt"
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, CURRENT_TIMESTAMP)
                `,
                [
                    registrationId,
                    email,
                    username,
                    passwordHash,
                    registrationData.firstName?.trim() || null,
                    registrationData.lastName?.trim() || null,
                    otpHash,
                    expiresAt,
                ]
            );
        }

        try {
            await sendEmail(email, otp);
        } catch (error) {
            if (error?.code === "EMAIL_DELIVERY_FAILED") {
                throw error;
            }
            throw createError(
                "Unable to send the verification email. Check your email settings and try again.",
                503
            );
        }

        await client.query("COMMIT");
        return verificationResponse(registrationId, email, expiresAt);
    } catch (error) {
        await client.query("ROLLBACK");
        if (error.code === "23505") {
            throw createError(
                "Unable to start registration. Check your details or sign in if you already have an account.",
                409
            );
        }
        throw error;
    } finally {
        client.release();
    }
};

export const resendRegistrationVerification = async (
    registrationId,
    sendEmail = sendVerificationEmail
) => {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const result = await client.query(
            `
            SELECT id, email, "lastSentAt"
            FROM "PendingRegistration"
            WHERE id = $1
            FOR UPDATE
            `,
            [registrationId]
        );
        const pending = result.rows[0];
        if (!pending) {
            throw createError("Verification request is invalid or expired", 400);
        }
        if (isCoolingDown(pending.lastSentAt)) {
            throw createError("Please wait before requesting another code", 429);
        }

        const otp = generateOtp();
        const expiresAt = new Date(Date.now() + OTP_LIFETIME_MS);
        const otpHash = hashOtp(registrationId, pending.email, otp);
        await client.query(
            `
            UPDATE "PendingRegistration"
            SET "otpHash" = $1,
                "expiresAt" = $2,
                attempts = 0,
                "lastSentAt" = CURRENT_TIMESTAMP,
                "updatedAt" = CURRENT_TIMESTAMP
            WHERE id = $3
            `,
            [otpHash, expiresAt, registrationId]
        );

        try {
            await sendEmail(pending.email, otp);
        } catch (error) {
            if (error?.code === "EMAIL_DELIVERY_FAILED") {
                throw error;
            }
            throw createError(
                "Unable to send the verification email. Check your email settings and try again.",
                503
            );
        }

        await client.query("COMMIT");
        return verificationResponse(registrationId, pending.email, expiresAt);
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
};

export const verifyRegistrationOtp = async (registrationId, otp) => {
    const client = await pool.connect();
    let committed = false;
    try {
        await client.query("BEGIN");
        const result = await client.query(
            `
            SELECT *
            FROM "PendingRegistration"
            WHERE id = $1
            FOR UPDATE
            `,
            [registrationId]
        );
        const pending = result.rows[0];
        if (!pending) {
            throw createError("Verification code is invalid or expired", 400);
        }
        if (new Date(pending.expiresAt).getTime() <= Date.now()) {
            await client.query(
                `DELETE FROM "PendingRegistration" WHERE id = $1`,
                [registrationId]
            );
            await client.query("COMMIT");
            committed = true;
            throw createError("Verification code is invalid or expired", 400);
        }
        if (pending.attempts >= MAX_OTP_ATTEMPTS) {
            throw createError(
                "Too many incorrect codes. Request a new verification code.",
                429
            );
        }

        const submittedHash = hashOtp(registrationId, pending.email, otp);
        if (!safeEqual(pending.otpHash, submittedHash)) {
            const attemptResult = await client.query(
                `
                UPDATE "PendingRegistration"
                SET attempts = attempts + 1,
                    "updatedAt" = CURRENT_TIMESTAMP
                WHERE id = $1
                RETURNING attempts
                `,
                [registrationId]
            );
            await client.query("COMMIT");
            committed = true;
            if (attemptResult.rows[0].attempts >= MAX_OTP_ATTEMPTS) {
                throw createError(
                    "Too many incorrect codes. Request a new verification code.",
                    429
                );
            }
            throw createError("Verification code is incorrect", 400);
        }

        const existingUser = await client.query(
            `SELECT id FROM "User" WHERE email = $1 OR username = $2 LIMIT 1`,
            [pending.email, pending.username]
        );
        if (existingUser.rowCount > 0) {
            await client.query(
                `DELETE FROM "PendingRegistration" WHERE id = $1`,
                [registrationId]
            );
            await client.query("COMMIT");
            committed = true;
            throw createError(
                "Unable to complete registration. Check your details or sign in if you already have an account.",
                409
            );
        }

        const userResult = await client.query(
            `
            INSERT INTO "User" (
                email,
                username,
                "passwordHash",
                "firstName",
                "lastName",
                "emailVerified",
                "updatedAt"
            )
            VALUES ($1, $2, $3, $4, $5, TRUE, CURRENT_TIMESTAMP)
            RETURNING
                id,
                email,
                username,
                "firstName",
                "lastName",
                role,
                status,
                "emailVerified",
                "kycStatus",
                "createdAt"
            `,
            [
                pending.email,
                pending.username,
                pending.passwordHash,
                pending.firstName,
                pending.lastName,
            ]
        );
        await client.query(
            `DELETE FROM "PendingRegistration" WHERE id = $1`,
            [registrationId]
        );
        await client.query("COMMIT");
        committed = true;
        return userResult.rows[0];
    } catch (error) {
        if (!committed) {
            await client.query("ROLLBACK");
        }
        if (error.code === "23505") {
            throw createError(
                "Unable to complete registration. Check your details or sign in if you already have an account.",
                409
            );
        }
        throw error;
    } finally {
        client.release();
    }
};
