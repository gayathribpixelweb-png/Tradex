
import jwt from "jsonwebtoken";
import pool from "../config/db.js";
import { refreshUserSession } from "../services/authService.js";

const refreshCookieOptions = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
};

const setRefreshedSession = (req, res, accessToken, refreshToken, expiresAt) => {
    res.cookie(
        "refreshToken",
        refreshToken,
        {
            ...refreshCookieOptions,
            expires: expiresAt,
        }
    );
    res.set("X-Access-Token", accessToken);
    res.locals.accessToken = accessToken;
};

const tryRefreshSession = async (req, res) => {
    const refreshToken = req.cookies?.refreshToken;

    if (!refreshToken) {
        return null;
    }

    try {
        const result = await refreshUserSession(refreshToken);
        setRefreshedSession(
            req,
            res,
            result.accessToken,
            result.refreshToken,
            result.refreshTokenExpiresAt
        );
        return result.accessToken;
    } catch {
        return null;
    }
};

// Verify access token and authenticate user
export const authenticateToken = async (req, res, next) => {
    try {
        const authHeader = req.headers.authorization;
        let token = authHeader?.startsWith("Bearer ")
            ? authHeader.split(" ")[1]
            : null;

        if (!process.env.JWT_ACCESS_SECRET) {
            throw new Error("JWT_ACCESS_SECRET is not configured");
        }

        let decoded;
        let verificationError = null;

        try {
            if (token) {
                decoded = jwt.verify(token, process.env.JWT_ACCESS_SECRET);
            }
        } catch (error) {
            verificationError = error;
        }

        if (!decoded) {
            const canRefresh =
                !token ||
                verificationError?.name === "TokenExpiredError";
            const refreshedToken = canRefresh
                ? await tryRefreshSession(req, res)
                : null;

            if (refreshedToken) {
                decoded = jwt.verify(
                    refreshedToken,
                    process.env.JWT_ACCESS_SECRET
                );
            } else if (!token) {
                return res.status(401).json({
                    success: false,
                    message: "Access token is required",
                });
            } else {
                return res.status(401).json({
                    success: false,
                    message:
                        verificationError?.name === "TokenExpiredError"
                            ? "Access token has expired"
                            : "Invalid access token",
                });
            }
        }

        // Confirm that the user still exists and is not blocked
        const result = await pool.query(
            `
            SELECT id, email, username, role, status, "kycStatus"
            FROM "User"
            WHERE id = $1
            LIMIT 1
            `,
            [decoded.userId]
        );

        if (result.rowCount === 0) {
            return res.status(401).json({
                success: false,
                message: "User account not found",
            });
        }

        const user = result.rows[0];

        if (
            user.status === "SUSPENDED" ||
            user.status === "BANNED"
        ) {
            return res.status(403).json({
                success: false,
                message: "Your account is currently unavailable",
            });
        }

        // Attach authenticated user to request
        req.user = {
            id: user.id,
            email: user.email,
            username: user.username,
            role: user.role,
            status: user.status,
            kycStatus: user.kycStatus,
        };

        next();

    } catch (error) {
        next(error);
    }
};

export const requireApprovedKyc = (req, res, next) => {
    if (req.user?.role === "SUPER_ADMIN") {
        return next();
    }

    if (req.user?.kycStatus !== "APPROVED") {
        return res.status(403).json({
            success: false,
            message: "KYC approval is required to access this feature",
            code: "KYC_REQUIRED",
            data: {
                kycStatus: req.user?.kycStatus || "NOT_SUBMITTED",
            },
        });
    }

    return next();
};

// Check user role for restricted routes
export const authorizeRoles = (...allowedRoles) => {
    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).json({
                success: false,
                message: "Authentication required",
            });
        }

        if (!allowedRoles.includes(req.user.role)) {
            return res.status(403).json({
                success: false,
                message: "You do not have permission to access this resource",
            });
        }

        next();
    };
};
