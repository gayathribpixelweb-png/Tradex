import nodemailer from "nodemailer";

let smtpTransporter;
let configuredTransportKey;

const createEmailError = (message, statusCode = 503) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = "EMAIL_DELIVERY_FAILED";
    return error;
};

const parseSmtpSecure = (rawSecure, port) => {
    if (rawSecure === undefined || rawSecure === "") {
        return port === 465;
    }

    const normalized = rawSecure.trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;

    throw new Error("SMTP_SECURE must be 'true' or 'false'");
};

const getSmtpConfig = () => {
    const requiredVars = [
        "SMTP_HOST",
        "SMTP_PORT",
        "SMTP_USER",
        "SMTP_PASSWORD",
        "MAIL_FROM",
    ];

    const missing = requiredVars.filter((name) => !process.env[name]?.trim());
    if (missing.length > 0) {
        console.error("[SMTP Config Error] Missing required environment variables:", missing);
        throw createEmailError("Email service is not configured");
    }

    const host = process.env.SMTP_HOST.trim();
    const port = Number(process.env.SMTP_PORT.trim());
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        console.error("[SMTP Config Error] Invalid SMTP_PORT value");
        throw createEmailError("Email service configuration is invalid");
    }

    let secure;
    try {
        secure = parseSmtpSecure(process.env.SMTP_SECURE, port);
    } catch {
        console.error("[SMTP Config Error] Invalid SMTP_SECURE value");
        throw createEmailError("Email service configuration is invalid");
    }

    const user = process.env.SMTP_USER.trim();
    const pass = process.env.SMTP_PASSWORD;
    const from = process.env.MAIL_FROM.trim();

    if (!pass || !pass.trim()) {
        console.error("[SMTP Config Error] Missing required environment variables:", ["SMTP_PASSWORD"]);
        throw createEmailError("Email service is not configured");
    }

    return {
        host,
        port,
        secure,
        user,
        pass,
        from,
    };
};

const getSmtpTransporter = (config) => {
    const transportKey = JSON.stringify([
        config.host,
        config.port,
        config.secure,
        config.user,
        config.pass,
    ]);

    if (!smtpTransporter || configuredTransportKey !== transportKey) {
        smtpTransporter = nodemailer.createTransport({
            host: config.host,
            port: config.port,
            secure: config.secure,
            auth: {
                user: config.user,
                pass: config.pass,
            },
            connectionTimeout: 10_000,
            greetingTimeout: 10_000,
            socketTimeout: 15_000,
        });
        configuredTransportKey = transportKey;
    }

    return smtpTransporter;
};

const getSmtpErrorMessage = (error) => {
    const code = error?.code;
    const responseCode = error?.responseCode;

    if (code === "EAUTH" || responseCode === 535 || responseCode === 534 || responseCode === 530) {
        return "Email service authentication failed. Unable to send verification email.";
    }

    if (code === "EENVELOPE" || responseCode === 550 || responseCode === 551 || responseCode === 553) {
        return "Verification email could not be delivered to this email address.";
    }

    if (code === "ETIMEDOUT" || (code === "ESOCKET" && /timeout/i.test(error?.message || ""))) {
        return "Email service timed out while sending the verification email. Please try again.";
    }

    if (
        ["ECONNECTION", "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENOTFOUND", "EAI_AGAIN", "EDNS", "ESOCKET"].includes(code) ||
        [421, 450, 451, 454].includes(responseCode)
    ) {
        return "Unable to reach the email service. Please try again shortly.";
    }

    return "Email service could not accept the verification email";
};

export const verifySmtpConnection = async () => {
    const config = getSmtpConfig();
    const transporter = getSmtpTransporter(config);
    await transporter.verify();
    return true;
};

export const sendVerificationEmail = async (email, otp) => {
    const config = getSmtpConfig();
    const transporter = getSmtpTransporter(config);

    let info;

    try {
        info = await transporter.sendMail({
            from: config.from,
            to: email,
            subject: "TradeX Email Verification",

            text: [
                "Hello,",
                "",
                "Thank you for registering with TradeX.",
                "",
                `Your email verification code is: ${otp}`,
                "",
                "This code expires in 5 minutes.",
                "",
                "If you did not request this verification, please ignore this email.",
                "",
                "Regards,",
                "TradeX Team",
            ].join("\n"),

            html: `
                <div style="background:#090c12;padding:36px 16px;font-family:Arial,sans-serif;color:#e5eaf1">
                  <div style="max-width:480px;margin:auto;border:1px solid #252d3b;border-radius:12px;background:#10141d;padding:32px">
                    <div style="color:#8798e8;font-size:12px;letter-spacing:2px;font-weight:700">TRADEX</div>
                    <h1 style="font-size:22px;margin:22px 0 12px">Verify your email</h1>
                    <p style="color:#a7b0be;line-height:1.6">Thank you for registering with TradeX. Enter this verification code to continue:</p>
                    <div style="margin:24px 0;padding:16px;border:1px solid #293142;border-radius:8px;background:#0d1118;text-align:center;color:#20c997;font-size:32px;font-weight:700;letter-spacing:8px">${otp}</div>
                    <p style="color:#8793a3;font-size:13px">This code expires in 5 minutes.</p>
                    <p style="color:#8793a3;font-size:13px;line-height:1.6">If you did not request this verification, please ignore this email.</p>
                    <p style="margin-top:24px;color:#a7b0be">Regards,<br />TradeX Team</p>
                  </div>
                </div>
            `,
        });
    } catch (error) {
        console.error("[SMTP Email Error]", {
            name: error?.name,
            code: error?.code,
            command: error?.command,
            responseCode: error?.responseCode,
            syscall: error?.syscall,
        });

        throw createEmailError(getSmtpErrorMessage(error));
    }

    if (!info?.messageId || (Array.isArray(info.rejected) && info.rejected.length > 0 && (!info.accepted || info.accepted.length === 0))) {
        console.error("[SMTP Error] Email was not accepted by SMTP server");
        throw createEmailError("Email service could not accept the verification email");
    }

    console.log("[SMTP Email Accepted]", {
        messageId: info.messageId,
        status: "accepted",
    });

    return {
        id: info.messageId,
        status: "accepted",
    };
};
