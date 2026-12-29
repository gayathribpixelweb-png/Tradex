
import express from "express";

import {
    chat,
    guideScreenshot,
    streamChat,
} from "../controllers/chatbotController.js";

import {
    authenticateToken,
} from "../middleware/authMiddleware.js";

const router = express.Router();

// All chatbot endpoints require an authenticated user.
router.use(authenticateToken);

// Normal chatbot response
router.post("/chat", chat);

// Streaming chatbot response
router.post("/chat/stream", streamChat);

// Screenshot proxy for authenticated visual guides.
router.get("/guides/:guide_id/screenshot", guideScreenshot);

export default router;
