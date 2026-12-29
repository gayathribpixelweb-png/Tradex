import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import nodemailer from "nodemailer";
import { sendVerificationEmail } from "../src/services/emailService.js";

const originalCreateTransport = nodemailer.createTransport;
const envKeys = [
    "SMTP_HOST",
    "SMTP_PORT",
    "SMTP_SECURE",
    "SMTP_USER",
    "SMTP_PASSWORD",
    "MAIL_FROM",
];
const TEST_SMTP_USER = 'smtp-test-user@example.invalid';
const TEST_SMTP_PASSWORD = 'not-a-real-smtp-password';
const TEST_EMAIL = 'recipient@example.invalid';
const TEST_MAIL_FROM = 'TradeX Test <noreply@example.invalid>';
const TEST_MESSAGE_ID = '<verification-test@example.invalid>';

const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));

const setTestSmtpEnv = () => {
    process.env.SMTP_HOST = "smtp.gmail.com";
    process.env.SMTP_PORT = "587";
    process.env.SMTP_SECURE = "false";
    process.env.SMTP_USER = TEST_SMTP_USER;
    process.env.SMTP_PASSWORD = TEST_SMTP_PASSWORD;
    process.env.MAIL_FROM = TEST_MAIL_FROM;
};

afterEach(() => {
    nodemailer.createTransport = originalCreateTransport;
    for (const key of envKeys) {
        if (originalEnv[key] === undefined) delete process.env[key];
        else process.env[key] = originalEnv[key];
    }
});

test("sends the existing OTP template with configured Gmail SMTP settings", async () => {
    setTestSmtpEnv();

    let transportConfig;
    let mailOptions;
    nodemailer.createTransport = (config) => {
        transportConfig = config;
        return {
            async sendMail(options) {
                mailOptions = options;
                return {
                    messageId: TEST_MESSAGE_ID,
                    accepted: [TEST_EMAIL],
                    rejected: [],
                };
            },
        };
    };

    const result = await sendVerificationEmail(TEST_EMAIL, "123456");

    assert.deepEqual(result, {
        id: TEST_MESSAGE_ID,
        status: "accepted",
    });
    assert.equal(transportConfig.host, "smtp.gmail.com");
    assert.equal(transportConfig.port, 587);
    assert.equal(transportConfig.secure, false);
    assert.deepEqual(transportConfig.auth, {
        user: TEST_SMTP_USER,
        pass: TEST_SMTP_PASSWORD,
    });
    assert.equal(mailOptions.from, TEST_MAIL_FROM);
    assert.equal(mailOptions.to, TEST_EMAIL);
    assert.equal(mailOptions.subject, "TradeX Email Verification");
    assert.match(mailOptions.text, /Your email verification code is: 123456/);
    assert.match(mailOptions.html, /Verify your email/);
    assert.match(mailOptions.html, /123456/);
});

test("validates required SMTP environment variables", async () => {
    setTestSmtpEnv();
    delete process.env.SMTP_PASSWORD;

    await assert.rejects(
        sendVerificationEmail(TEST_EMAIL, "123456"),
        (error) => error.statusCode === 503
            && error.code === "EMAIL_DELIVERY_FAILED"
            && error.message === "Email service is not configured"
    );
});

test("turns SMTP failures into safe backend errors without exposing secrets", async (t) => {
    const cases = [
        {
            name: "authentication failure",
            smtpError: Object.assign(new Error("Invalid login: 535-5.7.8 Username and Password not accepted"), {
                code: "EAUTH",
                responseCode: 535,
            }),
            expectedMessage: "Email service authentication failed. Unable to send verification email.",
        },
        {
            name: "invalid recipient",
            smtpError: Object.assign(new Error("Recipient address rejected"), {
                code: "EENVELOPE",
                responseCode: 550,
            }),
            expectedMessage: "Verification email could not be delivered to this email address.",
        },
        {
            name: "connection timeout",
            smtpError: Object.assign(new Error("Connection timeout"), {
                code: "ETIMEDOUT",
            }),
            expectedMessage: "Email service timed out while sending the verification email. Please try again.",
        },
        {
            name: "network or SMTP unavailable",
            smtpError: Object.assign(new Error("connect ECONNREFUSED"), {
                code: "ECONNREFUSED",
            }),
            expectedMessage: "Unable to reach the email service. Please try again shortly.",
        },
    ];

    let smtpUserIndex = 0;
    for (const testCase of cases) {
        await t.test(testCase.name, async () => {
            setTestSmtpEnv();
            // Vary SMTP_USER per subtest to ensure transporter cache updates with env changes
            process.env.SMTP_USER = `smtp-cache-user-${smtpUserIndex++}@example.invalid`;

            nodemailer.createTransport = () => ({
                async sendMail() {
                    throw testCase.smtpError;
                },
            });

            await assert.rejects(
                sendVerificationEmail(TEST_EMAIL, "123456"),
                (error) => error.statusCode === 503
                    && error.code === "EMAIL_DELIVERY_FAILED"
                    && error.message === testCase.expectedMessage
                    && !error.message.includes("test-app-password-secret")
                    && !error.message.includes("123456")
            );
        });
    }
});
