
import express from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";

import {
    sendRegistrationOtp,
    resendRegistrationOtp,
    verifyRegistration,
    login,
    refresh,
    logout,
} from "../controllers/authController.js";

import validate from "../middleware/validate.js";
import { authenticateToken } from "../middleware/authMiddleware.js";

const router = express.Router();

// ==========================================
// VALIDATION SCHEMAS
// ==========================================

const registerSchema = z.object({
    firstName: z.string().trim().min(1).max(80),

    lastName: z.string().trim().min(1).max(80),

    email: z.string().trim().email().max(254),

    username: z.string()
        .trim()
        .min(3)
        .max(30)
        .regex(/^[a-zA-Z0-9_]+$/),

    password: z.string()
        .min(12)
        .refine(
            (value) => Buffer.byteLength(value, "utf8") <= 72,
            "Password must not exceed 72 UTF-8 bytes"
        ),
}).strict();

const registrationIdSchema = z.object({
    registrationId: z.string().uuid(),
}).strict();

const verifyRegistrationSchema = registrationIdSchema.extend({
    otp: z.string().regex(/^\d{6}$/, "Verification code must contain 6 digits"),
}).strict();

const loginSchema = z.object({
    identifier: z.string().trim().min(1).max(254),

    password: z.string().min(1).max(72),
}).strict();

// ==========================================
// RATE LIMITERS
// ==========================================

const sendOtpLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    standardHeaders: "draft-8",
    legacyHeaders: false,
});

const verifyOtpLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: "draft-8",
    legacyHeaders: false,
});

const resendOtpLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: "draft-8",
    legacyHeaders: false,
});

const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: "draft-8",
    legacyHeaders: false,
});

const refreshLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    standardHeaders: "draft-8",
    legacyHeaders: false,
});

// ==========================================
// EMAIL-VERIFIED REGISTRATION API
router.post(
    "/register/send-otp",
    sendOtpLimiter,
    validate(registerSchema),
    sendRegistrationOtp
);
router.post(
    "/register/resend-otp",
    resendOtpLimiter,
    validate(registrationIdSchema),
    resendRegistrationOtp
);
router.post(
    "/register/verify-otp",
    verifyOtpLimiter,
    validate(verifyRegistrationSchema),
    verifyRegistration
);

// ==========================================
// LOGIN API
// ==========================================

router.post(
    "/login",
    loginLimiter,
    validate(loginSchema),
    login
);

// ==========================================
// REFRESH TOKEN API
// ==========================================

router.post(
    "/refresh",
    refreshLimiter,
    refresh
);

// ==========================================
// LOGOUT API
// ==========================================

router.post(
    "/logout",
    logout
);

// ==========================================
// GET LOGGED-IN USER
// ==========================================

router.get(
    "/me",
    authenticateToken,
    (req, res) => {
        const responseData = {
            user: req.user,
        };

        if (res.locals.accessToken) {
            responseData.accessToken = res.locals.accessToken;
        }

        return res.status(200).json({
            success: true,
            message: "Authentication successful",
            data: responseData,
        });
    }
);

export default router;
