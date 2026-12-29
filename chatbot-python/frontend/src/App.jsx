import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { consumeChatStream, guideScreenshotUrl } from "./chatStream.js";
import { createSessionId, rotateSessionId } from "./session.js";
import "./App.css";

const API_URL = (
  import.meta.env.VITE_API_URL || "http://127.0.0.1:8000"
).replace(/\/+$/, "");

const REQUEST_TIMEOUT_MS = 90000;
const MAX_QUESTION_LENGTH = 2000;

const INITIAL_MESSAGES = [
  {
    id: "welcome",
    role: "assistant",
    content:
      "Hello! 👋 Welcome to Crypto Assistant. I can help you understand cryptocurrency, blockchain, wallets, trading, and more. What would you like to know?",
  },
];

function createMessageId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function App() {
  const [isOpen, setIsOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState(INITIAL_MESSAGES);

  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);
  const inFlightRef = useRef(false);
  const abortControllerRef = useRef(null);
  const userAbortedRef = useRef(false);
  const timeoutIdRef = useRef(null);
  const sessionIdRef = useRef(createSessionId());

  useEffect(() => {
    if (isOpen) {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages, loading, isOpen]);

  useEffect(() => {
    if (isOpen) {
      inputRef.current?.focus();
    }
  }, [isOpen]);

  useEffect(() => {
    return () => {
      userAbortedRef.current = true;
      clearTimeout(timeoutIdRef.current);
      abortControllerRef.current?.abort();
    };
  }, []);

  const updateAssistantMessage = (assistantId, content, isError = false) => {
    setMessages((previous) =>
      previous.map((msg) =>
        msg.id === assistantId ? { ...msg, content, isError } : msg
      )
    );
  };

  const updateAssistantGuide = (assistantId, guide) => {
    setMessages((previous) =>
      previous.map((msg) =>
        msg.id === assistantId ? { ...msg, guide } : msg
      )
    );
  };

  const stopGenerating = () => {
    if (!abortControllerRef.current) return;
    userAbortedRef.current = true;
    clearTimeout(timeoutIdRef.current);
    abortControllerRef.current.abort();
  };

  const clearChat = () => {
    if (abortControllerRef.current) {
      userAbortedRef.current = true;
      clearTimeout(timeoutIdRef.current);
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    inFlightRef.current = false;
    setLoading(false);
    setQuestion("");
    setMessages(INITIAL_MESSAGES);
    rotateSessionId(sessionIdRef);
    inputRef.current?.focus();
  };

  const sendMessage = async (event) => {
    event.preventDefault();

    const userQuestion = question.trim();
    if (!userQuestion || loading || inFlightRef.current) return;

    inFlightRef.current = true;
    userAbortedRef.current = false;
    setQuestion("");
    setLoading(true);

    const userMsgId = createMessageId();
    const assistantMsgId = createMessageId();

    setMessages((previous) => [
      ...previous,
      { id: userMsgId, role: "user", content: userQuestion },
      { id: assistantMsgId, role: "assistant", content: "", isStreaming: true },
    ]);

    const controller = new AbortController();
    abortControllerRef.current = controller;
    timeoutIdRef.current = setTimeout(() => {
      userAbortedRef.current = false;
      controller.abort();
    }, REQUEST_TIMEOUT_MS);

    let accumulatedText = "";

    try {
      const response = await fetch(`${API_URL}/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: userQuestion, top_k: 4, session_id: sessionIdRef.current }),
        signal: controller.signal,
      });

      if (response.status === 429) {
        throw new Error("RATE_LIMIT");
      }

      if (response.status === 404) {
        const fallbackRes = await fetch(`${API_URL}/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ question: userQuestion, top_k: 4, session_id: sessionIdRef.current }),
          signal: controller.signal,
        });

        if (fallbackRes.status === 429) {
          throw new Error("RATE_LIMIT");
        }
        if (!fallbackRes.ok) {
          throw new Error("Unable to get a response from the chatbot.");
        }

        const data = await fallbackRes.json();
        updateAssistantMessage(assistantMsgId, data.answer);
        return;
      }

      if (!response.ok || !response.body) {
        throw new Error("Unable to get a response from the chatbot.");
      }

      await consumeChatStream(response, {
        onGuide: (guide) => updateAssistantGuide(assistantMsgId, guide),
        onToken: (content) => {
          accumulatedText += content;
          updateAssistantMessage(assistantMsgId, accumulatedText);
        },
      });

      if (!accumulatedText.trim()) {
        throw new Error("Empty response received.");
      }
    } catch (error) {
      if (error?.name === "AbortError" && userAbortedRef.current) {
        if (!accumulatedText.trim()) {
          updateAssistantMessage(assistantMsgId, "Generation stopped.", false);
        }
      } else if (error?.name === "AbortError") {
        updateAssistantMessage(
          assistantMsgId,
          "The request took too long to respond. Please try asking a shorter question or try again.",
          true
        );
      } else if (error?.message === "RATE_LIMIT") {
        updateAssistantMessage(
          assistantMsgId,
          "You're sending messages too quickly. Please wait a moment and try again.",
          true
        );
      } else {
        updateAssistantMessage(
          assistantMsgId,
          "Sorry, I couldn't reach the chatbot server right now. Please try again in a moment.",
          true
        );
      }
    } finally {
      clearTimeout(timeoutIdRef.current);
      timeoutIdRef.current = null;
      abortControllerRef.current = null;
      userAbortedRef.current = false;
      inFlightRef.current = false;
      setLoading(false);

      setMessages((previous) =>
        previous.map((msg) =>
          msg.id === assistantMsgId ? { ...msg, isStreaming: false } : msg
        )
      );
    }
  };

  return (
    <div className="chatbot-container">
      {isOpen && (
        <div
          className="chat-window"
          role="dialog"
          aria-label="Cryptocurrency Knowledge Base Assistant"
        >
          <div className="chat-header">
            <div className="bot-avatar" aria-hidden="true">
              ₿
            </div>

            <div className="header-info">
              <h3>Crypto Assistant</h3>
              <span>● Knowledge Base Assistant</span>
            </div>

            <div className="header-actions">
              <button
                type="button"
                className="clear-button"
                onClick={clearChat}
                aria-label="Clear chat"
                title="Clear chat"
              >
                Clear
              </button>

              <button
                type="button"
                className="close-button"
                onClick={() => setIsOpen(false)}
                aria-label="Close chatbot"
              >
                ×
              </button>
            </div>
          </div>

          <div className="chat-messages" aria-live="polite">
            {messages.map((message) => {
              const isWaitingForFirstToken =
                message.role === "assistant" &&
                message.isStreaming &&
                !message.content;

              return (
                <div
                  key={message.id}
                  className={`message-row ${message.role}`}
                >
                  <div
                    className={`message-bubble ${
                      isWaitingForFirstToken ? "typing" : ""
                    } ${message.isError ? "error-bubble" : ""}`}
                  >
                    {message.role === "assistant" ? (
                      <>
                        {isWaitingForFirstToken && (
                          <span className="typing-dots" aria-label="Thinking">
                            Thinking...
                          </span>
                        )}
                        {message.content && (
                          <ReactMarkdown remarkPlugins={[remarkGfm]}>
                            {message.content}
                          </ReactMarkdown>
                        )}
                        {message.guide?.screenshot_url && (
                          <figure className="guide-preview">
                            <img
                              className="guide-screenshot"
                              src={guideScreenshotUrl(
                                message.guide.screenshot_url,
                                API_URL
                              )}
                              alt={`${message.guide.title || "Visual guide"} screenshot`}
                            />
                            <figcaption>
                              {message.guide.title || "Visual guide"}
                            </figcaption>
                          </figure>
                        )}
                      </>
                    ) : (
                      <p>{message.content}</p>
                    )}
                  </div>
                </div>
              );
            })}

            <div ref={messagesEndRef} />
          </div>

          <form className="chat-input-area" onSubmit={sendMessage}>
            <input
              ref={inputRef}
              type="text"
              placeholder="Ask about cryptocurrency..."
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              maxLength={MAX_QUESTION_LENGTH}
              disabled={loading}
              aria-label="Ask a cryptocurrency question"
            />

            {loading ? (
              <button
                type="button"
                className="stop-button"
                onClick={stopGenerating}
                aria-label="Stop generating"
                title="Stop generating"
              >
                ■
              </button>
            ) : (
              <button
                type="submit"
                disabled={!question.trim()}
                aria-label="Send message"
              >
                ➤
              </button>
            )}
          </form>

          <div className="chat-footer">
            Powered by Cryptocurrency Knowledge Base
          </div>
        </div>
      )}

      <button
        type="button"
        className="chat-launcher"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-label={isOpen ? "Close chatbot" : "Open chatbot"}
        aria-expanded={isOpen}
      >
        {isOpen ? "×" : "💬"}
      </button>
    </div>
  );
}

export default App;
