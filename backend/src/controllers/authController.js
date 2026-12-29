
import {
    loginUser,
    refreshUserSession,
    logoutUser,
} from "../services/authService.js";
import {
    startRegistrationVerification,
    resendRegistrationVerification,
    verifyRegistrationOtp,
} from "../services/registrationVerificationService.js";

import { successResponse } from "../utils/response.js";

const isProduction = process.env.NODE_ENV === "production";

const refreshCookieOptions = {
    httpOnly: true,
    secure: isProduction,
    sameSite: "lax",
    path: "/",
};

export const sendRegistrationOtp = async (req, res, next) => {
    try {
        const verification = await startRegistrationVerification(req.body);
        return successResponse(
            res,
            202,
            "If eligible, a verification email has been queued. Check your inbox shortly. If you already have an account, sign in.",
            verification
        );
    } catch (error) {
        next(error);
    }
};

export const resendRegistrationOtp = async (req, res, next) => {
    try {
        const verification = await resendRegistrationVerification(
            req.body.registrationId
        );
        return successResponse(
            res,
            200,
            "A new verification email has been queued",
            verification
        );
    } catch (error) {
        next(error);
    }
};

export const verifyRegistration = async (req, res, next) => {
    try {
        const user = await verifyRegistrationOtp(
            req.body.registrationId,
            req.body.otp
        );
        return successResponse(
            res,
            201,
            "Email verified successfully. Account created successfully.",
            { user }
        );
    } catch (error) {
        next(error);
    }
};

// ==========================================
// LOGIN
// ==========================================

export const login = async (req, res, next) => {
    try {
        const result = await loginUser(req.body, req);

        res.cookie(
            "refreshToken",
            result.refreshToken,
            {
                ...refreshCookieOptions,
                expires: result.refreshTokenExpiresAt,
            }
        );

        return successResponse(
            res,
            200,
            "Login successful",
            {
                user: result.user,
                accessToken: result.accessToken,
            }
        );

    } catch (error) {
        next(error);
    }
};

// ==========================================
// REFRESH TOKEN
// ==========================================

export const refresh = async (req, res, next) => {
    try {
        const oldRefreshToken = req.cookies?.refreshToken;

        const result = await refreshUserSession(
            oldRefreshToken
        );

        // Replace old cookie with new refresh token
        res.cookie(
            "refreshToken",
            result.refreshToken,
            {
                ...refreshCookieOptions,
                expires: result.refreshTokenExpiresAt,
            }
        );

        return successResponse(
            res,
            200,
            "Token refreshed successfully",
            {
                accessToken: result.accessToken,
            }
        );

    } catch (error) {
        next(error);
    }
};

// ==========================================
// LOGOUT
// ==========================================

export const logout = async (req, res, next) => {
    try {
        const refreshToken = req.cookies?.refreshToken;

        await logoutUser(refreshToken);

        // Clear refresh token cookie
        res.clearCookie(
            "refreshToken",
            refreshCookieOptions
        );

        return successResponse(
            res,
            200,
            "Logout successful",
            {}
        );

    } catch (error) {
        next(error);
    }
};
