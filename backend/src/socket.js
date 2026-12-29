import jwt from "jsonwebtoken";
import pool from "./config/db.js";
import { Server } from "socket.io";

let socketServer = null;

export const emitTradingUpdate = ({
    pairSymbol,
    pairId,
    userIds = [],
    order,
    reason,
}) => {
    if (!socketServer) return;

    const pairRoom = pairSymbol ? `pair:${pairSymbol}` : pairId ? `pair:${pairId}` : null;
    if (pairRoom) {
        socketServer.to(pairRoom).emit("pair:update", {
            pairSymbol,
            pairId,
            reason,
        });
    }
    for (const userId of new Set(userIds.filter(Boolean))) {
        socketServer.to(`user:${userId}`).emit("order:update", {
            order,
            reason,
        });
        socketServer.to(`user:${userId}`).emit("wallet:update", {
            reason,
        });
    }
};

export const attachSocketServer = (httpServer) => {
    const io = new Server(httpServer, {
        cors: {
            origin: process.env.FRONTEND_URL,
            credentials: true,
        },
    });

    io.use(async (socket, next) => {
        try {
            const token =
                socket.handshake.auth?.token ||
                socket.handshake.headers.authorization?.replace(/^Bearer\s+/i, "");

            if (!token) {
                return next(new Error("Access token is required"));
            }
            if (!process.env.JWT_ACCESS_SECRET) {
                return next(new Error("JWT access secret is not configured"));
            }

            const decoded = jwt.verify(token, process.env.JWT_ACCESS_SECRET);
            const result = await pool.query(
                `SELECT id, role, status FROM "User" WHERE id = $1`,
                [decoded.userId]
            );
            if (
                result.rowCount === 0 ||
                ["SUSPENDED", "BANNED"].includes(result.rows[0].status)
            ) {
                return next(new Error("Unauthorized"));
            }

            socket.user = result.rows[0];
            return next();
        } catch {
            return next(new Error("Invalid access token"));
        }
    });

    io.on("connection", (socket) => {
        socket.join(`user:${socket.user.id}`);

        socket.on("subscribe:pair", (pairId) => {
            if (typeof pairId === "string") {
                socket.join(`pair:${pairId}`);
            }
        });

        socket.on("unsubscribe:pair", (pairId) => {
            if (typeof pairId === "string") {
                socket.leave(`pair:${pairId}`);
            }
        });
    });

    socketServer = io;
    return io;
};
