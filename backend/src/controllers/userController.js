import {
    getCurrentProfile,
    updateCurrentProfile,
    changeUserPassword,
} from "../services/userService.js";
import { successResponse } from "../utils/response.js";

export const getProfile = async (req, res, next) => {
    try {
        const profile = await getCurrentProfile(req.user.id);
        return successResponse(res, 200, "Profile retrieved successfully", {
            profile,
        });
    } catch (error) {
        next(error);
    }
};

export const updateProfile = async (req, res, next) => {
    try {
        const profile = await updateCurrentProfile(req.user.id, req.body);
        return successResponse(res, 200, "Profile updated successfully", {
            profile,
        });
    } catch (error) {
        next(error);
    }
};

export const changePassword = async (req, res, next) => {
    try {
        await changeUserPassword(
            req.user.id,
            req.body.currentPassword,
            req.body.newPassword
        );
        return successResponse(res, 200, "Password changed successfully", {});
    } catch (error) {
        next(error);
    }
};
