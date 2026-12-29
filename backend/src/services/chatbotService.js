
const CHATBOT_BASE_URL = (
    process.env.CHATBOT_PYTHON_BASE_URL ||
    "http://127.0.0.1:8000"
).replace(/\/+$/, "");

const CHATBOT_TIMEOUT_MS = 90000;
const GUIDE_SCREENSHOT_TIMEOUT_MS = 20000;

// Normal chatbot response
export const sendChatbotMessage = async (
    { question, top_k = 4, session_id = null },
    signal
) => {
    try {
        const response = await fetch(`${CHATBOT_BASE_URL}/chat`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
            body: JSON.stringify({
                question,
                top_k,
                session_id,
            }),
            signal: signal || AbortSignal.timeout(CHATBOT_TIMEOUT_MS),
        });

        const responseText = await response.text();

        let data;

        try {
            data = JSON.parse(responseText);
        } catch {
            throw new Error(
                `Invalid response received from Python chatbot: ${responseText}`
            );
        }

        if (!response.ok) {
            const error = new Error(
                data.detail ||
                data.message ||
                "Python chatbot request failed"
            );

            error.status = response.status;
            throw error;
        }

        return data;

    } catch (error) {
        console.error("[Chatbot] Normal request failed:", {
            message: error.message,
            name: error.name,
            cause: error.cause?.message,
            causeCode: error.cause?.code,
        });

        throw error;
    }
};

// Streaming chatbot response
export const streamChatbotMessage = async (
    { question, top_k = 4, session_id = null },
    signal
) => {
    const url = `${CHATBOT_BASE_URL}/chat/stream`;

    try {
        console.log("[Chatbot] Connecting to Python:", url);

        const response = await fetch(url, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Accept": "application/x-ndjson",
            },
            body: JSON.stringify({
                question,
                top_k,
                session_id,
            }),
            signal: signal || AbortSignal.timeout(CHATBOT_TIMEOUT_MS),
        });

        console.log("[Chatbot] Python status:", response.status);
        console.log(
            "[Chatbot] Python content type:",
            response.headers.get("content-type")
        );

        if (!response.ok) {
            const errorText = await response.text();

            let message = "Python chatbot streaming request failed";

            try {
                const data = JSON.parse(errorText);
                message = data.detail || data.message || message;
            } catch {
                message = errorText || message;
            }

            const error = new Error(message);
            error.status = response.status;

            throw error;
        }

        if (!response.body) {
            throw new Error(
                "Python chatbot returned an empty response stream"
            );
        }

        return response;

    } catch (error) {
        console.error("[Chatbot] Python streaming fetch failed:", {
            message: error.message,
            name: error.name,
            cause: error.cause?.message,
            causeCode: error.cause?.code,
            aborted: signal?.aborted,
        });

        throw error;
    }
};

export const getChatbotGuideScreenshot = async (
    guideId,
    signal
) => {
    const url =
        `${CHATBOT_BASE_URL}/guides/` +
        `${encodeURIComponent(guideId)}/screenshot`;

    return fetch(url, {
        headers: {
            Accept: "image/png",
        },
        signal: signal || AbortSignal.timeout(
            GUIDE_SCREENSHOT_TIMEOUT_MS
        ),
    });
};
