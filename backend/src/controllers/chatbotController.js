
import { randomUUID } from "node:crypto";

import {
    getChatbotGuideScreenshot,
    sendChatbotMessage,
    streamChatbotMessage,
} from "../services/chatbotService.js";

// Keep Node.js timeout longer than the frontend timeout (480 seconds).
const STREAM_TIMEOUT_MS = 510000;

// Validate chatbot request
const validateChatRequest = (body) => {
    const {
        question,
        top_k = 4,
        session_id = null,
    } = body || {};

    if (
        typeof question !== "string" ||
        !question.trim()
    ) {
        return {
            error: "Please enter a valid question",
        };
    }

    if (question.trim().length > 2000) {
        return {
            error: "Question cannot exceed 2000 characters",
        };
    }

    if (
        !Number.isInteger(top_k) ||
        top_k < 1 ||
        top_k > 10
    ) {
        return {
            error: "top_k must be an integer between 1 and 10",
        };
    }

    if (
        session_id !== null &&
        (
            typeof session_id !== "string" ||
            !session_id.trim() ||
            session_id.length > 128
        )
    ) {
        return {
            error: "Invalid session ID",
        };
    }

    return {
        data: {
            question: question.trim(),
            top_k,
            session_id,
        },
    };
};

// Normal chatbot response
export const chat = async (req, res) => {
    try {
        const validation = validateChatRequest(req.body);

        if (validation.error) {
            return res.status(400).json({
                success: false,
                message: validation.error,
            });
        }

        const result = await sendChatbotMessage(
            validation.data
        );

        return res.status(200).json({
            success: true,
            data: result,
        });

    } catch (error) {
        console.error(
            "[Chatbot] Normal controller error:",
            error
        );

        if (res.headersSent || res.destroyed) {
            return;
        }

        return res.status(error.status || 502).json({
            success: false,
            message:
                error.message ||
                "Chatbot service is currently unavailable",
        });
    }
};

export const guideScreenshot = async (req, res) => {
    const { guide_id: guideId } = req.params;

    if (
        typeof guideId !== "string" ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(guideId)
    ) {
        return res.status(400).json({
            success: false,
            message: "Invalid guide ID",
        });
    }

    try {
        const upstream = await getChatbotGuideScreenshot(guideId);

        if (!upstream.ok) {
            return res.status(
                upstream.status === 404 ? 404 : 502
            ).json({
                success: false,
                message: upstream.status === 404
                    ? "Guide screenshot not found"
                    : "Guide screenshot is unavailable",
            });
        }

        const contentType = upstream.headers
            .get("content-type")
            ?.split(";")[0]
            .trim()
            .toLowerCase();

        if (contentType !== "image/png") {
            return res.status(502).json({
                success: false,
                message: "Guide screenshot is unavailable",
            });
        }

        const image = Buffer.from(await upstream.arrayBuffer());
        const isPng =
            image.length >= 8 &&
            image.subarray(0, 8).equals(
                Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
            );

        if (!isPng) {
            return res.status(502).json({
                success: false,
                message: "Guide screenshot is unavailable",
            });
        }

        res.setHeader("Content-Type", "image/png");
        res.setHeader("Cache-Control", "private, no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");

        return res.status(200).send(image);
    } catch (error) {
        const timedOut =
            error.name === "TimeoutError" ||
            error.name === "AbortError";

        console.error("[Chatbot] Guide screenshot proxy failed:", {
            guideId,
            name: error.name,
        });

        return res.status(timedOut ? 504 : 502).json({
            success: false,
            message: timedOut
                ? "Guide screenshot request timed out"
                : "Guide screenshot is unavailable",
        });
    }
};

// Streaming chatbot response
export const streamChat = async (req, res) => {
    const validation = validateChatRequest(req.body);

    if (validation.error) {
        return res.status(400).json({
            success: false,
            message: validation.error,
        });
    }

    const suppliedRequestId = req.get("x-request-id");
    const requestId =
        typeof suppliedRequestId === "string" &&
        /^[A-Za-z0-9._-]{1,128}$/.test(suppliedRequestId)
            ? suppliedRequestId
            : randomUUID();
    const requestStartedAt = Date.now();
    const logLifecycle = (event, details = {}) => {
        console.info("[Chatbot] stream_lifecycle", {
            requestId,
            event,
            elapsedMs: Date.now() - requestStartedAt,
            ...details,
        });
    };

    const abortController = new AbortController();

    let reader = null;
    let upstream = null;
    let clientDisconnected = false;
    let chunksForwarded = 0;

    const handleClientDisconnect = (source) => {
        if (res.writableFinished || clientDisconnected) {
            return;
        }

        clientDisconnected = true;
        logLifecycle("client_disconnected", { source });

        if (!abortController.signal.aborted) {
            abortController.abort();
            logLifecycle("upstream_abort_requested", { source });
        }
    };

    const handleRequestAborted = () => {
        logLifecycle("req_aborted", {
            requestComplete: req.complete,
        });
        handleClientDisconnect("req.aborted");
    };

    const handleResponseClose = () => {
        logLifecycle("res_close", {
            headersSent: res.headersSent,
            writableEnded: res.writableEnded,
            writableFinished: res.writableFinished,
        });
        handleClientDisconnect("res.close");
    };

    const handleResponseFinish = () => {
        logLifecycle("res_finish");
    };

    req.on("aborted", handleRequestAborted);
    res.once("close", handleResponseClose);
    res.once("finish", handleResponseFinish);

    try {
        const timeoutSignal = AbortSignal.timeout(
            STREAM_TIMEOUT_MS
        );
        timeoutSignal.addEventListener(
            "abort",
            () => {
                if (!res.writableFinished && !clientDisconnected) {
                    logLifecycle("node_timeout", {
                        timeoutMs: STREAM_TIMEOUT_MS,
                    });
                }
            },
            { once: true }
        );

        const requestSignal = AbortSignal.any([
            abortController.signal,
            timeoutSignal,
        ]);

        logLifecycle("request_received", {
            timeoutMs: STREAM_TIMEOUT_MS,
        });
        logLifecycle("python_request_started");

        upstream = await streamChatbotMessage(
            validation.data,
            requestSignal
        );

        logLifecycle("python_response_headers", {
            status: upstream.status,
            contentType: upstream.headers.get("content-type"),
        });

        if (
            clientDisconnected ||
            res.destroyed ||
            abortController.signal.aborted
        ) {
            logLifecycle("client_disconnected_before_python_response");

            await upstream.body?.cancel().catch(() => {});
            return;
        }

        if (!upstream.body) {
            throw new Error(
                "Python chatbot returned an empty response stream."
            );
        }

        // Forward Python response headers.
        res.status(200);

        res.setHeader(
            "Content-Type",
            upstream.headers.get("content-type") ||
                "application/x-ndjson"
        );

        res.setHeader(
            "Cache-Control",
            "no-cache, no-transform"
        );

        res.setHeader(
            "X-Accel-Buffering",
            "no"
        );

        res.setHeader(
            "Connection",
            "keep-alive"
        );

        res.setHeader("X-Request-ID", requestId);
        res.flushHeaders();
        logLifecycle("response_headers_flushed", {
            status: 200,
            contentType:
                upstream.headers.get("content-type") ||
                "application/x-ndjson",
        });

        reader = upstream.body.getReader();

        logLifecycle("python_stream_forwarding");

        while (true) {
            if (
                clientDisconnected ||
                res.destroyed ||
                abortController.signal.aborted
            ) {
                console.warn(
                    "[Chatbot] Streaming interrupted. Cancelling upstream."
                );

                await reader.cancel().catch(() => {});
                return;
            }

            const { done, value } = await reader.read();

            if (done) {
                break;
            }

            if (
                clientDisconnected ||
                res.destroyed ||
                abortController.signal.aborted
            ) {
                await reader.cancel().catch(() => {});
                return;
            }

            const canContinue = res.write(
                Buffer.from(value)
            );
            chunksForwarded += 1;

            if (chunksForwarded === 1) {
                logLifecycle("first_chunk_forwarded", {
                    bytes: value.byteLength,
                });
            }

            // Respect Node.js response backpressure.
            if (!canContinue) {
                await new Promise((resolve, reject) => {
                    const cleanup = () => {
                        res.off("drain", onDrain);
                        res.off("close", onClose);
                    };

                    const onDrain = () => {
                        cleanup();
                        resolve();
                    };

                    const onClose = () => {
                        cleanup();
                        reject(
                            new Error(
                                "Client disconnected during streaming."
                            )
                        );
                    };

                    res.once("drain", onDrain);
                    res.once("close", onClose);

                    if (res.destroyed) {
                        onClose();
                    }
                });
            }
        }

        if (!res.destroyed && !res.writableEnded) {
            res.end();
        }

        logLifecycle("stream_completed", { chunksForwarded });

    } catch (error) {
        const timedOut =
            error.name === "TimeoutError" ||
            error.name === "AbortError" &&
            !abortController.signal.aborted;

        console.error("[Chatbot] stream_lifecycle", {
            requestId,
            event: "controller_error",
            elapsedMs: Date.now() - requestStartedAt,
            message: error.message,
            name: error.name,
            cause: error.cause?.message,
            aborted: abortController.signal.aborted,
            timedOut,
            clientDisconnected,
            headersSent: res.headersSent,
            destroyed: res.destroyed,
            writableEnded: res.writableEnded,
            writableFinished: res.writableFinished,
        });

        if (reader) {
            await reader.cancel().catch(() => {});
        } else if (upstream?.body) {
            await upstream.body.cancel().catch(() => {});
        }

        if (
            clientDisconnected ||
            res.destroyed ||
            res.writableFinished
        ) {
            return;
        }

        if (!res.headersSent) {
            return res.status(
                timedOut ? 504 : error.status || 502
            ).json({
                success: false,
                message: timedOut
                    ? "Chatbot response timed out. Please try again."
                    : error.message ||
                        "Chatbot streaming service is unavailable",
            });
        }

        // HTTP headers have already been sent.
        // End the stream without attempting to send a second response.
        if (!res.writableEnded) {
            res.end();
        }

    } finally {
        if (reader) {
            try {
                reader.releaseLock();
            } catch {
                // Reader may already be released.
            }
        }

        req.off("aborted", handleRequestAborted);
    }
};
