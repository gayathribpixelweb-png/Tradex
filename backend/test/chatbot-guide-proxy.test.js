import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { EventEmitter } from "node:events";

import {
    chat,
    guideScreenshot,
    streamChat,
} from "../src/controllers/chatbotController.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
    globalThis.fetch = originalFetch;
});

class MockResponse extends EventEmitter {
    constructor() {
        super();
        this.headers = {};
        this.chunks = [];
        this.destroyed = false;
        this.writableEnded = false;
        this.writableFinished = false;
        this.headersSent = false;
    }

    status(statusCode) {
        this.statusCode = statusCode;
        return this;
    }

    setHeader(name, value) {
        this.headers[name.toLowerCase()] = value;
    }

    flushHeaders() {
        this.headersSent = true;
    }

    write(chunk) {
        this.headersSent = true;
        this.chunks.push(Buffer.from(chunk));
        return true;
    }

    end() {
        this.writableEnded = true;
        this.writableFinished = true;
        this.emit("finish");
    }

    json(body) {
        this.jsonBody = body;
        return this;
    }

    send(body) {
        this.body = body;
        this.writableEnded = true;
        this.writableFinished = true;
        return this;
    }
}

function createRequest({ body, params } = {}) {
    const request = new EventEmitter();
    request.body = body;
    request.params = params;
    request.get = () => undefined;
    return request;
}

test("normal chatbot response preserves visual guide metadata", async () => {
    const visualGuide = {
        guide_id: "deposit",
        title: "Deposit funds",
        instructions: ["Open Wallet", "Select Deposit"],
    };
    globalThis.fetch = async () => new Response(
        JSON.stringify({
            answer: "Open your wallet to deposit.",
            sources: [],
            visual_guide: visualGuide,
        }),
        { headers: { "Content-Type": "application/json" } }
    );

    const response = new MockResponse();
    await chat(
        createRequest({
            body: { question: "How do I deposit?" },
        }),
        response
    );

    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.jsonBody.data.visual_guide, visualGuide);
});

test("normal chatbot response without a guide remains a plain response", async () => {
    globalThis.fetch = async () => new Response(
        JSON.stringify({
            answer: "Trading is available from the Markets page.",
            sources: [],
        }),
        { headers: { "Content-Type": "application/json" } }
    );

    const response = new MockResponse();
    await chat(
        createRequest({
            body: { question: "Where can I trade?" },
        }),
        response
    );

    assert.equal(response.statusCode, 200);
    assert.equal(
        response.jsonBody.data.answer,
        "Trading is available from the Markets page."
    );
    assert.equal(
        Object.hasOwn(response.jsonBody.data, "visual_guide"),
        false
    );
});

test("streaming proxy forwards guide NDJSON events unchanged", async () => {
    const events = [
        { type: "token", content: "Open your wallet." },
        {
            type: "guide",
            visual_guide: {
                guide_id: "deposit",
                title: "Deposit funds",
                instructions: ["Select Deposit"],
            },
        },
        { type: "done", sources: [] },
    ].map((event) => `${JSON.stringify(event)}\n`).join("");
    globalThis.fetch = async () => new Response(events, {
        headers: { "Content-Type": "application/x-ndjson" },
    });

    const response = new MockResponse();
    await streamChat(
        createRequest({
            body: { question: "How do I deposit?" },
        }),
        response
    );

    assert.equal(
        Buffer.concat(response.chunks).toString("utf8"),
        events
    );
    assert.match(response.headers["content-type"], /application\/x-ndjson/);
    assert.equal(response.writableEnded, true);
});

test("authenticated guide screenshot proxy returns validated PNG bytes", async () => {
    const png = Buffer.from([
        137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0,
    ]);
    let requestedUrl;
    globalThis.fetch = async (url, options) => {
        requestedUrl = url;
        assert.equal(options.headers.Accept, "image/png");
        return new Response(png, {
            headers: { "Content-Type": "image/png" },
        });
    };

    const response = new MockResponse();
    await guideScreenshot(
        createRequest({ params: { guide_id: "deposit" } }),
        response
    );

    assert.equal(
        new URL(requestedUrl).pathname,
        "/guides/deposit/screenshot"
    );
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["content-type"], "image/png");
    assert.equal(response.headers["cache-control"], "private, no-store");
    assert.deepEqual(response.body, png);
});

test("guide screenshot proxy rejects unsafe IDs without contacting Python", async () => {
    let fetchCalled = false;
    globalThis.fetch = async () => {
        fetchCalled = true;
        throw new Error("Unexpected fetch");
    };

    const response = new MockResponse();
    await guideScreenshot(
        createRequest({ params: { guide_id: "../secrets" } }),
        response
    );

    assert.equal(response.statusCode, 400);
    assert.equal(fetchCalled, false);
});
