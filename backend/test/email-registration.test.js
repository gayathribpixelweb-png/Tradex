import assert from "node:assert/strict";
import bcrypt from "bcrypt";
import { afterEach, beforeEach, test } from "node:test";
import pool from "../src/config/db.js";
import {
    resendRegistrationVerification,
    startRegistrationVerification,
    verifyRegistrationOtp,
} from "../src/services/registrationVerificationService.js";

class MemoryDatabase {
    pending = new Map();
    users = [];
    tail = Promise.resolve();

    async connect() {
        return new MemoryClient(this);
    }

    async acquire() {
        const previous = this.tail;
        let release;
        const current = new Promise((resolve) => {
            release = resolve;
        });
        this.tail = previous.then(() => current);
        await previous;
        return release;
    }
}

class MemoryClient {
    constructor(database) {
        this.database = database;
        this.releaseLock = null;
        this.transaction = null;
    }

    async query(statement, values = []) {
        const sql = statement.replace(/\s+/g, " ").trim();
        if (sql === "BEGIN") {
            this.releaseLock = await this.database.acquire();
            this.transaction = {
                pending: new Map(this.database.pending),
                users: [...this.database.users],
            };
            return { rows: [], rowCount: 0 };
        }
        if (sql === "COMMIT") {
            this.database.pending = this.transaction.pending;
            this.database.users = this.transaction.users;
            this.transaction = null;
            this.releaseLock?.();
            this.releaseLock = null;
            return { rows: [], rowCount: 0 };
        }
        if (sql === "ROLLBACK") {
            this.transaction = null;
            this.releaseLock?.();
            this.releaseLock = null;
            return { rows: [], rowCount: 0 };
        }
        if (sql.startsWith('SELECT id FROM "User"')) {
            const user = this.transaction.users.find(
                (item) => item.email === values[0] || item.username === values[1]
            );
            return { rows: user ? [{ id: user.id }] : [], rowCount: user ? 1 : 0 };
        }
        if (sql.startsWith('SELECT id, "lastSentAt" FROM "PendingRegistration"')) {
            const pending = [...this.transaction.pending.values()].find(
                (item) => item.email === values[0]
            );
            return { rows: pending ? [{ id: pending.id, lastSentAt: pending.lastSentAt }] : [], rowCount: pending ? 1 : 0 };
        }
        if (sql.startsWith('SELECT id, email, "lastSentAt" FROM "PendingRegistration"')) {
            const pending = this.transaction.pending.get(values[0]);
            return { rows: pending ? [{ id: pending.id, email: pending.email, lastSentAt: pending.lastSentAt }] : [], rowCount: pending ? 1 : 0 };
        }
        if (sql.startsWith('SELECT * FROM "PendingRegistration"')) {
            const pending = this.transaction.pending.get(values[0]);
            return { rows: pending ? [{ ...pending }] : [], rowCount: pending ? 1 : 0 };
        }
        if (sql.startsWith('INSERT INTO "PendingRegistration"')) {
            const [id, email, username, passwordHash, firstName, lastName, otpHash, expiresAt] = values;
            if ([...this.transaction.pending.values()].some((item) => item.username === username)) {
                const error = new Error("duplicate username");
                error.code = "23505";
                throw error;
            }
            this.transaction.pending.set(id, {
                id,
                email,
                username,
                passwordHash,
                firstName,
                lastName,
                otpHash,
                expiresAt,
                attempts: 0,
                lastSentAt: new Date(),
            });
            return { rows: [], rowCount: 1 };
        }
        if (sql.startsWith('UPDATE "PendingRegistration" SET username')) {
            const [username, passwordHash, firstName, lastName, otpHash, expiresAt, id] = values;
            const pending = this.transaction.pending.get(id);
            Object.assign(pending, {
                username,
                passwordHash,
                firstName,
                lastName,
                otpHash,
                expiresAt,
                attempts: 0,
                lastSentAt: new Date(),
            });
            return { rows: [], rowCount: 1 };
        }
        if (sql.startsWith('UPDATE "PendingRegistration" SET "otpHash"')) {
            const [otpHash, expiresAt, id] = values;
            const pending = this.transaction.pending.get(id);
            Object.assign(pending, { otpHash, expiresAt, attempts: 0, lastSentAt: new Date() });
            return { rows: [], rowCount: 1 };
        }
        if (sql.startsWith('UPDATE "PendingRegistration" SET attempts')) {
            const pending = this.transaction.pending.get(values[0]);
            pending.attempts += 1;
            return { rows: [{ attempts: pending.attempts }], rowCount: 1 };
        }
        if (sql.startsWith('INSERT INTO "User"')) {
            const [email, username, passwordHash, firstName, lastName] = values;
            const user = {
                id: `user-${this.transaction.users.length + 1}`,
                email,
                username,
                passwordHash,
                firstName,
                lastName,
                emailVerified: true,
                role: "USER",
                status: "ACTIVE",
                kycStatus: "NOT_SUBMITTED",
                createdAt: new Date(),
            };
            this.transaction.users.push(user);
            return { rows: [user], rowCount: 1 };
        }
        if (sql.startsWith('DELETE FROM "PendingRegistration"')) {
            const deleted = this.transaction.pending.delete(values[0]);
            return { rows: [], rowCount: deleted ? 1 : 0 };
        }
        throw new Error(`Unexpected SQL in email registration test: ${sql}`);
    }

    release() {}
}

const originalConnect = pool.connect;
const originalOtpSecret = process.env.EMAIL_OTP_SECRET;
let database;
let sentCodes;
let sendEmail;

const registration = {
    firstName: "Ada",
    lastName: "Lovelace",
    email: "Ada@example.com",
    username: "AdaL",
    password: "a-strong-password-123",
};

const incorrectOtp = (correctOtp) => correctOtp === "000000" ? "999999" : "000000";

beforeEach(() => {
    database = new MemoryDatabase();
    sentCodes = [];
    sendEmail = async (email, otp) => sentCodes.push({ email, otp });
    pool.connect = () => database.connect();
    process.env.EMAIL_OTP_SECRET = "test-secret-with-more-than-32-bytes-long";
});

afterEach(() => {
    pool.connect = originalConnect;
    if (originalOtpSecret === undefined) delete process.env.EMAIL_OTP_SECRET;
    else process.env.EMAIL_OTP_SECRET = originalOtpSecret;
});

test("creates the account only after a correct email OTP and stores only a password hash", async () => {
    const request = await startRegistrationVerification(registration, sendEmail);
    assert.equal(database.users.length, 0);
    assert.match(sentCodes[0].otp, /^\d{6}$/);

    const pending = database.pending.get(request.registrationId);
    assert.ok(pending);
    assert.notEqual(pending.passwordHash, registration.password);
    assert.equal(await bcrypt.compare(registration.password, pending.passwordHash), true);

    const user = await verifyRegistrationOtp(request.registrationId, sentCodes[0].otp);
    assert.equal(user.email, "ada@example.com");
    assert.equal(user.emailVerified, true);
    assert.equal(database.users.length, 1);
    assert.equal(database.pending.size, 0);
});

test("rejects an incorrect OTP without creating an account", async () => {
    const request = await startRegistrationVerification(registration, sendEmail);
    await assert.rejects(
        verifyRegistrationOtp(request.registrationId, incorrectOtp(sentCodes[0].otp)),
        (error) => error.statusCode === 400
    );
    assert.equal(database.users.length, 0);
    assert.equal(database.pending.get(request.registrationId).attempts, 1);
});

test("rejects expired OTPs and removes the expired request", async () => {
    const request = await startRegistrationVerification(registration, sendEmail);
    database.pending.get(request.registrationId).expiresAt = new Date(Date.now() - 1000);
    await assert.rejects(
        verifyRegistrationOtp(request.registrationId, sentCodes[0].otp),
        (error) => error.statusCode === 400
    );
    assert.equal(database.users.length, 0);
    assert.equal(database.pending.has(request.registrationId), false);
});

test("OTP is single-use and resend invalidates the previous code", async () => {
    const request = await startRegistrationVerification(registration, sendEmail);
    database.pending.get(request.registrationId).lastSentAt = new Date(Date.now() - 61_000);
    await resendRegistrationVerification(request.registrationId, sendEmail);
    assert.notEqual(sentCodes[1].otp, sentCodes[0].otp);

    await assert.rejects(
        verifyRegistrationOtp(request.registrationId, sentCodes[0].otp),
        (error) => error.statusCode === 400
    );
    const user = await verifyRegistrationOtp(request.registrationId, sentCodes[1].otp);
    assert.equal(user.emailVerified, true);
    await assert.rejects(
        verifyRegistrationOtp(request.registrationId, sentCodes[1].otp),
        (error) => error.statusCode === 400
    );
    assert.equal(database.users.length, 1);
});

test("blocks verification after five incorrect attempts", async () => {
    const request = await startRegistrationVerification(registration, sendEmail);
    for (let attempt = 0; attempt < 5; attempt += 1) {
        await assert.rejects(
            verifyRegistrationOtp(request.registrationId, incorrectOtp(sentCodes[0].otp)),
            (error) => error.statusCode === (attempt === 4 ? 429 : 400)
        );
    }
    await assert.rejects(
        verifyRegistrationOtp(request.registrationId, sentCodes[0].otp),
        (error) => error.statusCode === 429
    );
    assert.equal(database.users.length, 0);
});

test("enforces the resend cooldown", async () => {
    const request = await startRegistrationVerification(registration, sendEmail);
    await assert.rejects(
        resendRegistrationVerification(request.registrationId, sendEmail),
        (error) => error.statusCode === 429
    );
    assert.equal(sentCodes.length, 1);
});

test("does not deliver a code for an already registered email", async () => {
    database.users.push({ id: "existing", email: "ada@example.com", username: "other" });
    const request = await startRegistrationVerification(registration, sendEmail);
    assert.equal(sentCodes.length, 0);
    assert.equal(database.pending.size, 0);
    await assert.rejects(
        verifyRegistrationOtp(request.registrationId, "123456"),
        (error) => error.statusCode === 400
    );
});

test("rejects unknown registration IDs and rolls back when email delivery fails", async () => {
    await assert.rejects(
        verifyRegistrationOtp("00000000-0000-4000-8000-000000000000", "123456"),
        (error) => error.statusCode === 400
    );
    await assert.rejects(
        startRegistrationVerification(registration, async () => {
            throw new Error("SMTP failure");
        }),
        (error) => error.statusCode === 503
    );
    assert.equal(database.pending.size, 0);
    assert.equal(database.users.length, 0);
});

test("serializes simultaneous verification requests so only one account is created", async () => {
    const request = await startRegistrationVerification(registration, sendEmail);
    const results = await Promise.allSettled([
        verifyRegistrationOtp(request.registrationId, sentCodes[0].otp),
        verifyRegistrationOtp(request.registrationId, sentCodes[0].otp),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(results.filter((result) => result.status === "rejected").length, 1);
    assert.equal(database.users.length, 1);
});
