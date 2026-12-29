import { Router } from "express";
import { z } from "zod";

import { authenticateToken } from "../middleware/authMiddleware.js";
import validate from "../middleware/validate.js";
import {
    getProfile,
    updateProfile,
    changePassword,
} from "../controllers/userController.js";

const router = Router();

const profileSchema = z.object({
    firstName: z.string().trim().max(100).nullable().optional(),
    lastName: z.string().trim().max(100).nullable().optional(),
    phone: z.string().trim().max(30).nullable().optional(),
    country: z.string().trim().max(100).nullable().optional(),
}).strict();

const passwordSchema = z.object({
    currentPassword: z.string().min(1).max(72),
    newPassword: z.string()
        .min(12)
        .max(72)
        .refine(
            (value) => Buffer.byteLength(value, "utf8") <= 72,
            "Password must not exceed 72 UTF-8 bytes"
        ),
}).strict();

router.use(authenticateToken);

router.get("/me", getProfile);
router.patch("/me", validate(profileSchema), updateProfile);
router.post("/change-password", validate(passwordSchema), changePassword);

export default router;
