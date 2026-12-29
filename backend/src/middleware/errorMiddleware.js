const errorMiddleware = (err, req, res, next) => {
    const statusCode = err.statusCode || 500;

    // Only log unexpected server errors — 4xx are expected client errors
    if (statusCode >= 500) {
        console.error("Server Error:", err);
    }

    res.status(statusCode).json({
        success: false,
        message:
            statusCode === 500
                ? "Internal server error"
                : err.message,
    });
};

export default errorMiddleware;
