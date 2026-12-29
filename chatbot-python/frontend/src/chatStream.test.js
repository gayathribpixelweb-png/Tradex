import test from "node:test";
import assert from "node:assert/strict";
import { consumeChatStream, guideScreenshotUrl } from "./chatStream.js";

test("registration and login guide events reach the answer with their image URLs", async () => {
  const encoder = new TextEncoder();
  const cases = [
    ["register", "Register"],
    ["login", "Login"],
  ];

  for (const [guideId, title] of cases) {
    const events = [
      {
        type: "guide",
        guide: {
          guide_id: guideId,
          title,
          screenshot_url: `/guides/${guideId}/screenshot`,
        },
      },
      { type: "token", content: "Follow these steps." },
      { type: "done", sources: [{ title: "TradeX account workflow" }] },
    ];
    const ndjson = `${events.map((event) => JSON.stringify(event)).join("\n")}\n`;
    const chunks = [
      ndjson.slice(0, 11),
      ndjson.slice(11, 69),
      ndjson.slice(69),
    ];
    const body = new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });

    let guide;
    let answer = "";
    let sources;
    await consumeChatStream(
      { body },
      {
        onGuide: (value) => {
          guide = value;
        },
        onToken: (content) => {
          answer += content;
        },
        onDone: (event) => {
          sources = event.sources;
        },
      }
    );

    assert.equal(guide.guide_id, guideId);
    assert.equal(
      guideScreenshotUrl(guide.screenshot_url, "http://127.0.0.1:8000"),
      `http://127.0.0.1:8000/guides/${guideId}/screenshot`
    );
    assert.equal(answer, "Follow these steps.");
    assert.deepEqual(sources, [{ title: "TradeX account workflow" }]);
  }
});
