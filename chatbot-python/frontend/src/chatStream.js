export async function consumeChatStream(response, handlers) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const dispatchLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    const eventData = JSON.parse(trimmed);
    if (
      eventData.type === "guide" &&
      typeof eventData.guide?.screenshot_url === "string"
    ) {
      handlers.onGuide?.(eventData.guide);
    } else if (eventData.type === "token" && eventData.content) {
      handlers.onToken?.(eventData.content);
    } else if (eventData.type === "done") {
      handlers.onDone?.(eventData);
    } else if (eventData.type === "error") {
      throw new Error(eventData.message || "Unable to generate an answer.");
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) dispatchLine(line);
    }

    buffer += decoder.decode();
    if (buffer.trim()) dispatchLine(buffer);
  } finally {
    reader.releaseLock();
  }
}

export function guideScreenshotUrl(screenshotPath, apiUrl) {
  return new URL(screenshotPath, `${apiUrl}/`).toString();
}
