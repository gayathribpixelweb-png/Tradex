
import dotenv from "dotenv";
dotenv.config();

import express from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import http from "node:http";

import pool from "./config/db.js";
import authRoutes from "./routes/authRoutes.js";
import kycRoutes from './routes/kycRoutes.js'
import userRoutes from "./routes/userRoutes.js";
import marketRoutes from "./routes/marketRoutes.js";
import walletRoutes from "./routes/walletRoutes.js";
import depositRoutes from "./routes/depositRoutes.js";
import withdrawalRoutes from "./routes/withdrawalRoutes.js";
import tradingRoutes from "./routes/tradingRoutes.js";
import adminRoutes from "./routes/adminRoutes.js";
import chatbotRoutes from "./routes/chatbotRoutes.js";
import errorMiddleware from "./middleware/errorMiddleware.js";
import { attachSocketServer } from "./socket.js";

const app = express();

// Security middleware
app.use(helmet());

// CORS configuration
app.use(cors({
    origin: process.env.FRONTEND_URL,
    credentials: true,
}));

// Request body parser
app.use(express.json({ limit: "10kb" }));

// Cookie parser for refresh-token cookies
app.use(cookieParser());

// Home route
app.get("/", (req, res) => {
    res.json({
        success: true,
        message: "Crypto Exchange Backend API is running",
    });
});

// Database health check
app.get("/api/health", async (req, res) => {
    try {
        await pool.query("SELECT 1");

        res.json({
            success: true,
            message: "Server and PostgreSQL are connected",
        });
    } catch (error) {
        console.error("Database health check failed:", error.message);

        res.status(503).json({
            success: false,
            message: "Database connection unavailable",
        });
    }
});

// Authentication routes
app.use("/api/auth", authRoutes);
app.use('/api/kyc', kycRoutes)
app.use("/api/users", userRoutes);
app.use("/api", marketRoutes);
app.use("/api/wallets", walletRoutes);
app.use("/api/deposits", depositRoutes);
app.use("/api/withdrawals", withdrawalRoutes);
app.use("/api/trading", tradingRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/chatbot", chatbotRoutes);

// 404 handler
app.use((req, res) => {
    res.status(404).json({
        success: false,
        message: "API route not found",
    });
});

// Global error handler

app.use(errorMiddleware);

// Start server
const PORT = process.env.PORT || 3000;

const server = http.createServer(app);
attachSocketServer(server);

server.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
});
