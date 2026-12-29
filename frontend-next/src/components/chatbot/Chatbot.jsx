
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import { createPortal } from "react-dom";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  BotMessageSquare,
  ChevronDown,
  ChevronUp,
  Lightbulb,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Trash2,
  UserRound,
  X,
} from "lucide-react";

import {
  getAccessToken,
  refreshAccessToken,
  api,
} from "@/src/lib/api";

import styles from "./Chatbot.module.css";

const API_BASE = (
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:3000/api"
).replace(/\/+$/, "");

// Allow time for Ollama queue waiting and answer generation.
const REQUEST_TIMEOUT_MS = 480000;
const MAX_QUESTION_LENGTH = 2000;

const SUGGESTED_QUESTIONS = [
  "How do I deposit cryptocurrency?",
  "How does spot trading work?",
  "How can I complete KYC verification?",
  "How do I withdraw funds?",
];

const WAITING_STATUSES = [
  "Understanding your question...",
  "Searching the knowledge base...",
  "Analyzing relevant information...",
  "Preparing your answer...",
  "Still working on your answer...",
];

function createId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function createSessionId() {
  return crypto.randomUUID();
}

function getVisualGuide(data) {
  const guide =
    data?.visual_guide ||
    data?.guide ||
    data?.data?.visual_guide ||
    data?.data?.guide ||
    (data?.type === "guide" || data?.type === "visual_guide"
      ? data?.data || data
      : null);

  return guide &&
    typeof guide === "object" &&
    typeof guide.guide_id === "string"
    ? guide
    : null;
}

function logChatbotLifecycle(requestId, event, details = {}) {
  console.info("[Chatbot] stream_lifecycle", {
    requestId,
    event,
    ...details,
  });
}

function getRequestHeaders(requestId) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/x-ndjson, application/json",
    "X-Request-ID": requestId,
  };

  const token = getAccessToken();

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  return headers;
}

async function sendChatbotRequest(url, requestBody, signal, requestId) {
  const makeRequest = () =>
    fetch(url, {
      method: "POST",
      headers: getRequestHeaders(requestId),
      credentials: "include",
      body: JSON.stringify(requestBody),
      signal,
    });

  const logResponse = (response) => {
    logChatbotLifecycle(requestId, "http_response", {
      status: response.status,
      contentType: response.headers.get("content-type"),
      responseRequestId: response.headers.get("x-request-id"),
      endpoint: new URL(url, window.location.origin).pathname,
    });
    return response;
  };

  let response = logResponse(await makeRequest());

  if (response.status === 401) {
    try {
      await refreshAccessToken();
      response = logResponse(await makeRequest());
    } catch {
      throw new Error("UNAUTHORIZED");
    }
  }

  return response;
}

function WaitingExperience() {
  const [statusIndex, setStatusIndex] = useState(0);

  useEffect(() => {
    if (statusIndex >= WAITING_STATUSES.length - 1) {
      return undefined;
    }

    const timeoutId = window.setTimeout(() => {
      setStatusIndex((current) => current + 1);
    }, 3500);

    return () => window.clearTimeout(timeoutId);
  }, [statusIndex]);

  return (
    <div className={styles.waitingExperience}>
      <div className={styles.waitingTop}>
        <div className={styles.waitingVisual} aria-hidden="true">
          <span
            className={`${styles.networkNode} ${styles.networkNodeOne}`}
          />
          <span
            className={`${styles.networkNode} ${styles.networkNodeTwo}`}
          />
          <span
            className={`${styles.networkNode} ${styles.networkNodeThree}`}
          />
          <div className={styles.waitingCore}>
            <BotMessageSquare size={18} strokeWidth={1.8} />
          </div>
        </div>

        <div className={styles.waitingCopy}>
          <span className={styles.waitingLabel}>TRADEX AI</span>
          <p
            key={statusIndex}
            className={styles.waitingStatus}
            aria-live="polite"
            aria-atomic="true"
          >
            {WAITING_STATUSES[statusIndex]}
          </p>
        </div>
      </div>

      <div className={styles.waitingFact}>
        <Lightbulb size={15} strokeWidth={1.8} aria-hidden="true" />
        <p>
          <strong>Crypto fact</strong>
          <span>
            Bitcoin&apos;s protocol caps total issuance at 21 million BTC.
          </span>
        </p>
      </div>
    </div>
  );
}

export function VisualGuide({ guide }) {
  const [imageUrl, setImageUrl] = useState(null);
  const [imageError, setImageError] = useState(false);
  const [imageLoading, setImageLoading] = useState(true);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [isPreviewClosing, setIsPreviewClosing] = useState(false);
  const guideId = guide?.guide_id;
  const title = guide?.title || "Visual guide";
  const instructions =
    guide?.instructions ?? guide?.relevant_instructions;
  const instructionItems = Array.isArray(instructions)
    ? instructions.filter(
        (instruction) =>
          typeof instruction === "string" && instruction.trim()
      )
    : [];
  const imageTriggerRef = useRef(null);
  const closeButtonRef = useRef(null);
  const closeTimeoutRef = useRef(null);
  const isPreviewOpenRef = useRef(false);
  const isPreviewClosingRef = useRef(false);

  const closePreview = useCallback(() => {
    if (!isPreviewOpenRef.current || isPreviewClosingRef.current) {
    return;
    }

    isPreviewClosingRef.current = true;
    setIsPreviewClosing(true);
    closeTimeoutRef.current = window.setTimeout(() => {
    isPreviewOpenRef.current = false;
    isPreviewClosingRef.current = false;
    setIsPreviewOpen(false);
    setIsPreviewClosing(false);
    closeTimeoutRef.current = null;
    }, 180);
  }, []);

  useEffect(() => {
    if (!isPreviewOpen) {
    return undefined;
    }

    const previousOverflow = document.body.style.overflow;
    const previouslyFocused = document.activeElement;
    document.body.style.overflow = "hidden";
    closeButtonRef.current?.focus();

    const handleKeyDown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closePreview();
    }
    };

    document.addEventListener("keydown", handleKeyDown);

    return () => {
    document.body.style.overflow = previousOverflow;
    document.removeEventListener("keydown", handleKeyDown);
    if (previouslyFocused instanceof HTMLElement) {
      previouslyFocused.focus();
    }
    };
  }, [isPreviewOpen, closePreview]);

  useEffect(() => () => {
    window.clearTimeout(closeTimeoutRef.current);
  }, []);

  useEffect(() => {
    if (!guideId) {
      return undefined;
    }

    let active = true;
    let objectUrl;

    api.get(
      `/chatbot/guides/${encodeURIComponent(guideId)}/screenshot`,
      { responseType: "blob" }
    ).then(({ data }) => {
      if (!(data instanceof Blob) || data.size === 0) {
        throw new Error("Guide screenshot response was empty");
      }

      const createdUrl = URL.createObjectURL(data);

      if (active) {
        objectUrl = createdUrl;
        setImageUrl(objectUrl);
      } else {
        URL.revokeObjectURL(createdUrl);
      }
    }).catch(() => {
      if (active) {
        setImageError(true);
      }
    }).finally(() => {
      if (active) {
        setImageLoading(false);
      }
    });

    return () => {
      active = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [guideId]);

  if (!guideId) {
    return null;
  }

  return (
    <>
      <figure className={styles.visualGuide}>
        <figcaption className={styles.visualGuideTitle}>{title}</figcaption>

        {imageLoading && (
          <div className={styles.visualGuideStatus} role="status">
            Loading screenshot...
          </div>
        )}

        {imageError && (
          <div className={styles.visualGuideStatus} role="status">
            Screenshot unavailable.
          </div>
        )}

        {imageUrl && (
          <button
            ref={imageTriggerRef}
            className={styles.visualGuideImageButton}
            type="button"
            aria-label={`Open ${title} screenshot full screen`}
            onClick={() => {
              window.clearTimeout(closeTimeoutRef.current);
              closeTimeoutRef.current = null;
              isPreviewClosingRef.current = false;
              isPreviewOpenRef.current = true;
              setIsPreviewClosing(false);
              setIsPreviewOpen(true);
            }}
          >
            <Image
              className={styles.visualGuideImage}
              src={imageUrl}
              alt={`${title} screenshot`}
              width={1440}
              height={1000}
              sizes="(max-width: 410px) 80vw, 310px"
              unoptimized
              onError={() => {
                setImageUrl(null);
                setImageError(true);
              }}
            />
            <span className={styles.visualGuideImageHint}>
              Click to enlarge
            </span>
          </button>
        )}

        {typeof instructions === "string" && instructions.trim() && (
          <div className={`${styles.markdown} ${styles.visualGuideInstructions}`}>
            <ReactMarkdown remarkPlugins={[remarkGfm]}>
              {instructions}
            </ReactMarkdown>
          </div>
        )}

        {instructionItems.length > 0 && (
          <ol className={styles.visualGuideInstructions}>
            {instructionItems.map((instruction, index) => (
              <li key={`${index}-${instruction}`}>{instruction}</li>
            ))}
          </ol>
        )}
      </figure>

      {isPreviewOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className={`${styles.previewOverlay} ${
              isPreviewClosing ? styles.previewClosing : ""
            }`}
            role="dialog"
            aria-modal="true"
            aria-label={`${title} screenshot preview`}
            onClick={(event) => {
              if (event.target === event.currentTarget) {
                closePreview();
              }
            }}
          >
            <button
              ref={closeButtonRef}
              className={styles.previewClose}
              type="button"
              aria-label="Close image preview"
              onClick={closePreview}
            >
              <X size={22} strokeWidth={1.8} />
            </button>
            <Image
              className={styles.previewImage}
              src={imageUrl}
              alt={`${title} screenshot enlarged`}
              width={1440}
              height={1000}
              sizes="100vw"
              unoptimized
              onError={() => {
                setImageUrl(null);
                setImageError(true);
                closePreview();
              }}
            />
          </div>,
          document.body
        )}
    </>
  );
}

export default function Chatbot() {
  const [isOpen, setIsOpen] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [question, setQuestion] = useState("");
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState([]);

  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);
  const inFlightRef = useRef(false);
  const abortControllerRef = useRef(null);
  const userAbortedRef = useRef(false);
  const abortCauseRef = useRef(null);
  const activeRequestIdRef = useRef(null);
  const timeoutIdRef = useRef(null);
  const sessionIdRef = useRef(null);

  if (sessionIdRef.current == null) {
    sessionIdRef.current = createSessionId();
  }

  useEffect(() => {
    if (isOpen && !isMinimized) {
      messagesEndRef.current?.scrollIntoView({
        behavior: "smooth",
      });
    }
  }, [messages, loading, isOpen, isMinimized]);

  useEffect(() => {
    if (isOpen && !isMinimized) {
      inputRef.current?.focus();
    }
  }, [isOpen, isMinimized]);

  useEffect(() => {
    return () => {
      userAbortedRef.current = true;
      clearTimeout(timeoutIdRef.current);

      if (
        abortControllerRef.current &&
        !abortControllerRef.current.signal.aborted
      ) {
        abortCauseRef.current = "unmount";
        logChatbotLifecycle(
          activeRequestIdRef.current,
          "frontend_unmount"
        );
        abortControllerRef.current.abort();
      }
    };
  }, []);

  const updateAssistantMessage = useCallback(
    (messageId, content, options = {}) => {
      setMessages((previous) =>
        previous.map((message) =>
          message.id === messageId
            ? { ...message, content, ...options }
            : message
        )
      );
    },
    []
  );

  const stopGenerating = () => {
    if (
      !abortControllerRef.current ||
      abortControllerRef.current.signal.aborted
    ) {
      return;
    }

    userAbortedRef.current = true;
    abortCauseRef.current = "stop";
    logChatbotLifecycle(activeRequestIdRef.current, "frontend_stop");

    clearTimeout(timeoutIdRef.current);
    abortControllerRef.current.abort();
  };
  
  const clearChat = () => {
  if (abortControllerRef.current) {
    userAbortedRef.current = true;
    abortCauseRef.current = "clear";
    logChatbotLifecycle(activeRequestIdRef.current, "frontend_clear");

    clearTimeout(timeoutIdRef.current);
    abortControllerRef.current.abort();

    // Do not reset abortControllerRef or inFlightRef here.
    // The request's finally block will clean them up.
  }

  setQuestion("");
  setMessages([]);
  sessionIdRef.current = createSessionId();
  inputRef.current?.focus();
};

  // const clearChat = () => {
  //   if (abortControllerRef.current) {
  //     userAbortedRef.current = true;

  //     clearTimeout(timeoutIdRef.current);
  //     abortControllerRef.current.abort();
  //     abortControllerRef.current = null;
  //   }

  //   inFlightRef.current = false;
  //   setLoading(false);
  //   setQuestion("");
  //   setMessages([]);
  //   sessionIdRef.current = createSessionId();
  //   inputRef.current?.focus();
  // };

  const sendMessage = async (event, questionOverride) => {
    event?.preventDefault();

    const userQuestion = (questionOverride ?? question).trim();

    if (!userQuestion || loading || inFlightRef.current) return;

    inFlightRef.current = true;
    userAbortedRef.current = false;
    abortCauseRef.current = null;
    const requestId = crypto.randomUUID();
    activeRequestIdRef.current = requestId;
    logChatbotLifecycle(requestId, "request_started");

    setQuestion("");
    setLoading(true);

    const userMessageId = createId();
    const assistantMessageId = createId();

    setMessages((previous) => [
      ...previous,
      {
        id: userMessageId,
        role: "user",
        content: userQuestion,
      },
      {
        id: assistantMessageId,
        role: "assistant",
        content: "",
        isStreaming: true,
      },
    ]);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    timeoutIdRef.current = setTimeout(() => {
      userAbortedRef.current = false;
      abortCauseRef.current = "timeout";
      logChatbotLifecycle(requestId, "frontend_timeout", {
        timeoutMs: REQUEST_TIMEOUT_MS,
      });
      controller.abort();
    }, REQUEST_TIMEOUT_MS);

    let accumulatedText = "";
    let requestStage = "fetch";

    const requestBody = {
      question: userQuestion,
      top_k: 4,
      session_id: sessionIdRef.current,
    };

    try {
      let response = await sendChatbotRequest(
        `${API_BASE}/chatbot/chat/stream`,
        requestBody,
        controller.signal,
        requestId
      );

      // Fallback to the normal chat endpoint if streaming is unavailable.
      if (response.status === 404) {
        requestStage = "fetch";
        response = await sendChatbotRequest(
          `${API_BASE}/chatbot/chat`,
          requestBody,
          controller.signal,
          requestId
        );

        if (!response.ok) {
          const errorText = await response.text();

          console.error("Chatbot API error:", {
            status: response.status,
            response: errorText,
          });

          if (response.status === 429) {
            throw new Error("RATE_LIMIT");
          }

          if (response.status === 401) {
            throw new Error("UNAUTHORIZED");
          }

          throw new Error(`CHAT_REQUEST_FAILED_${response.status}`);
        }

        const result = await response.json();
        const answer = result?.data?.answer;
        const visualGuide = getVisualGuide(result?.data);

        if (typeof answer !== "string" || !answer.trim()) {
          throw new Error("EMPTY_RESPONSE");
        }

        updateAssistantMessage(assistantMessageId, answer, {
          sources: result?.data?.sources || [],
          ...(visualGuide ? { visualGuide } : {}),
        });

        return;
      }

      if (!response.ok) {
        if (response.status === 429) {
          throw new Error("RATE_LIMIT");
        }

        if (response.status === 401) {
          throw new Error("UNAUTHORIZED");
        }

        const errorText = await response.text();

        console.error("Chatbot streaming API error:", {
          status: response.status,
          response: errorText,
        });

        throw new Error(`CHAT_REQUEST_FAILED_${response.status}`);
      }

      if (!response.body) {
        throw new Error("EMPTY_RESPONSE");
      }

      requestStage = "stream_read";
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      // Process each NDJSON event received from the Python backend.
      const processLine = (line) => {
        const trimmed = line.trim();

        if (!trimmed) return;

        let eventData;

        try {
          eventData = JSON.parse(trimmed);
        } catch (error) {
          console.error("Invalid chatbot streaming event:", trimmed);
          throw error;
        }

        // Handle generated answer tokens.
        if (eventData.type === "token" && eventData.content) {
          accumulatedText += eventData.content;

          updateAssistantMessage(
            assistantMessageId,
            accumulatedText
          );

          return;
        }

        if (
          eventData.type === "guide" ||
          eventData.type === "visual_guide"
        ) {
          const visualGuide = getVisualGuide(eventData);

          if (visualGuide) {
            updateAssistantMessage(
              assistantMessageId,
              accumulatedText,
              { visualGuide }
            );
          }

          return;
        }

        // Python may send sources as a separate event.
        // It may also include them in the final done event.
        if (
          eventData.type === "sources" ||
          eventData.type === "done"
        ) {
          const sources =
            eventData.sources ||
            eventData.data?.sources ||
            [];
          const visualGuide = getVisualGuide(eventData);

          // Use the final answer only if tokens were not received.
          const finalAnswer =
            eventData.answer ||
            eventData.data?.answer ||
            eventData.content;

          if (
            !accumulatedText.trim() &&
            typeof finalAnswer === "string" &&
            finalAnswer.trim()
          ) {
            accumulatedText = finalAnswer;
          }

          updateAssistantMessage(
            assistantMessageId,
            accumulatedText,
            {
              sources,
              ...(visualGuide ? { visualGuide } : {}),
            }
          );

          return;
        }

        // Handle errors sent by the Python backend.
        if (eventData.type === "error") {
          throw new Error(
            eventData.message || "CHAT_REQUEST_FAILED"
          );
        }
      };

      // Read the streaming response until the server closes it.
      while (true) {
        const { value, done } = await reader.read();

        if (done) break;

        buffer += decoder.decode(value, {
          stream: true,
        });

        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          processLine(line);
        }
      }

      // Process any remaining bytes after the stream finishes.
      buffer += decoder.decode();

      if (buffer.trim()) {
        processLine(buffer);
      }

      if (!accumulatedText.trim()) {
        throw new Error("EMPTY_RESPONSE");
      }
    } catch (error) {
      const abortCause = abortCauseRef.current;
      const explicitlyCancelled =
        userAbortedRef.current &&
        ["stop", "clear", "unmount"].includes(abortCause);

      logChatbotLifecycle(
        requestId,
        requestStage === "fetch" ? "fetch_error" : "stream_error",
        {
          stage: requestStage,
          name: error?.name,
          message: error?.message,
          abortCause,
        }
      );

      if (explicitlyCancelled) {
        if (abortCause === "stop" && !accumulatedText.trim()) {
          updateAssistantMessage(
            assistantMessageId,
            "Generation stopped."
          );
        }
      } else if (
        abortCause === "timeout" ||
        error?.name === "AbortError"
      ) {
        updateAssistantMessage(
          assistantMessageId,
          "The request took too long to respond. Please try again.",
          {
            isError: true,
            retryQuestion: userQuestion,
          }
        );
      } else if (error?.message === "RATE_LIMIT") {
        updateAssistantMessage(
          assistantMessageId,
          "You're sending messages too quickly. Please wait a moment and try again.",
          {
            isError: true,
            retryQuestion: userQuestion,
          }
        );
      } else if (error?.message === "UNAUTHORIZED") {
        updateAssistantMessage(
          assistantMessageId,
          "Your session may have expired. Please log in again to use the assistant.",
          {
            isError: true,
            retryQuestion: userQuestion,
          }
        );
      } else {
        console.error("TradeX chatbot error:", error);

        updateAssistantMessage(
          assistantMessageId,
          "Sorry, I couldn't reach the chatbot server right now. Please try again in a moment.",
          {
            isError: true,
            retryQuestion: userQuestion,
          }
        );
      }
    } finally {
      if (abortControllerRef.current === controller) {
        clearTimeout(timeoutIdRef.current);

        timeoutIdRef.current = null;
        abortControllerRef.current = null;
        userAbortedRef.current = false;
        abortCauseRef.current = null;
        activeRequestIdRef.current = null;
        inFlightRef.current = false;

        setLoading(false);

        setMessages((previous) =>
          previous.map((message) =>
            message.id === assistantMessageId
              ? { ...message, isStreaming: false }
              : message
          )
        );
      }
    }
  };

  const handleInputKeyDown = (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();

      if (question.trim() && !loading) {
        sendMessage();
      }
    }
  };

  return (
    <div className={styles.chatbotContainer}>
      {isOpen && (
        <section
          className={`${styles.chatWindow} ${
            isMinimized ? styles.minimized : ""
          }`}
          aria-label="TradeX AI Assistant chat"
        >
          <div className={styles.chatHeader}>
            <div className={styles.botAvatar} aria-hidden="true">
              <BotMessageSquare size={20} strokeWidth={1.8} />
            </div>

            <div className={styles.headerInfo}>
              <h2>TradeX AI</h2>
              <span className={styles.onlineStatus}>
                <span className={styles.statusDot} />
                Assistant online
              </span>
            </div>

            <div className={styles.headerActions}>
              <button
                type="button"
                className={styles.headerButton}
                onClick={clearChat}
                title="Clear conversation"
                aria-label="Clear conversation"
              >
                <Trash2 size={16} strokeWidth={1.8} />
              </button>

              <button
                type="button"
                className={styles.headerButton}
                onClick={() => setIsMinimized((previous) => !previous)}
                title={isMinimized ? "Expand chatbot" : "Minimize chatbot"}
                aria-label={isMinimized ? "Expand chatbot" : "Minimize chatbot"}
                aria-expanded={!isMinimized}
              >
                {isMinimized ? (
                  <ChevronUp size={17} strokeWidth={1.8} />
                ) : (
                  <ChevronDown size={17} strokeWidth={1.8} />
                )}
              </button>

              <button
                type="button"
                className={styles.headerButton}
                onClick={() => {
                  setIsOpen(false);
                  setIsMinimized(false);
                }}
                title="Close chatbot"
                aria-label="Close chatbot"
              >
                <X size={17} strokeWidth={1.8} />
              </button>
            </div>
          </div>

          {!isMinimized && (
            <>
              <div
                className={styles.chatMessages}
                aria-live="polite"
                aria-relevant="additions text"
              >
                {messages.length === 0 ? (
                  <div className={styles.welcome}>
                    <div className={styles.welcomeIcon}>
                      <Sparkles size={22} strokeWidth={1.7} />
                    </div>

                    <span className={styles.welcomeEyebrow}>
                      YOUR EXCHANGE ASSISTANT
                    </span>

                    <h3>Welcome to TradeX AI</h3>

                    <p>
                      Your assistant for cryptocurrency markets, trading,
                      wallets and account support.
                    </p>

                    <div className={styles.suggestions}>
                      <span className={styles.suggestionsLabel}>
                        START WITH A QUESTION
                      </span>

                      {SUGGESTED_QUESTIONS.map((suggestion) => (
                        <button
                          key={suggestion}
                          type="button"
                          className={styles.suggestion}
                          disabled={loading}
                          onClick={(event) =>
                            sendMessage(event, suggestion)
                          }
                        >
                          <span>{suggestion}</span>
                          <Send size={14} strokeWidth={1.8} />
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  messages.map((message) => {
                    const isWaitingForFirstToken =
                      message.isStreaming && !message.content;

                    return (
                      <div
                        key={message.id}
                        className={`${styles.messageRow} ${
                          message.role === "user"
                            ? styles.user
                            : styles.assistant
                        }`}
                      >
                        <div
                          className={`${styles.messageAvatar} ${
                            message.role === "user"
                              ? styles.userAvatar
                              : styles.assistantAvatar
                          }`}
                          aria-hidden="true"
                        >
                          {message.role === "user" ? (
                            <UserRound size={15} strokeWidth={1.8} />
                          ) : (
                            <BotMessageSquare size={15} strokeWidth={1.8} />
                          )}
                        </div>

                        <div
                          className={`${styles.messageContent} ${
                            message.role === "user"
                              ? styles.userContent
                              : ""
                          }`}
                        >
                          <div
                            className={`${styles.messageBubble} ${
                              isWaitingForFirstToken
                                ? styles.typing
                                : ""
                            } ${
                              message.isError
                                ? styles.errorBubble
                                : ""
                            }`}
                          >
                            {isWaitingForFirstToken ? (
                              <WaitingExperience />
                            ) : (
                              <>
                                {message.role === "assistant" ? (
                                  <div className={styles.markdown}>
                                    <ReactMarkdown
                                      remarkPlugins={[remarkGfm]}
                                    >
                                      {message.content}
                                    </ReactMarkdown>
                                  </div>
                                ) : (
                                  <p>{message.content}</p>
                                )}

                                {/* {message.sources?.length > 0 && (
                                  <div className={styles.sourceList}>
                                    <strong>Sources</strong>

                                    {message.sources.map((source, index) => {
                                      const title =
                                        source.title ||
                                        source.name ||
                                        source.source ||
                                        `Source ${index + 1}`;

                                      const url =
                                        source.url ||
                                        source.link ||
                                        source.source_url;

                                      return (
                                        <div key={`${title}-${index}`}>
                                          {url ? (
                                            <a
                                              href={url}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                            >
                                              {title}
                                            </a>
                                          ) : (
                                            <span>{title}</span>
                                          )}
                                        </div>
                                      );
                                    })}
                                  </div>
                                )} */}
                              </>
                            )}
                          </div>

                          {message.role === "assistant" &&
                            message.visualGuide && (
                              <VisualGuide
                                key={message.visualGuide.guide_id}
                                guide={message.visualGuide}
                              />
                            )}

                          {message.isError && message.retryQuestion && (
                            <button
                              type="button"
                              className={styles.retryButton}
                              disabled={loading}
                              onClick={(event) =>
                                sendMessage(event, message.retryQuestion)
                              }
                            >
                              <RotateCcw size={13} strokeWidth={1.9} />
                              Try again
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}

                <div ref={messagesEndRef} />
              </div>

              <form
                className={styles.chatInputArea}
                onSubmit={sendMessage}
              >
                <textarea
                  ref={inputRef}
                  rows={2}
                  placeholder="Ask about markets, trading, wallets..."
                  value={question}
                  onChange={(event) => setQuestion(event.target.value)}
                  onKeyDown={handleInputKeyDown}
                  maxLength={MAX_QUESTION_LENGTH}
                  disabled={loading}
                  aria-label="Ask a cryptocurrency question"
                />

                {loading ? (
                  <button
                    type="button"
                    className={styles.stopButton}
                    onClick={stopGenerating}
                    aria-label="Stop generating"
                    title="Stop generating"
                  >
                    <Square size={15} fill="currentColor" />
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={!question.trim()}
                    aria-label="Send message"
                    title="Send message"
                  >
                    <Send size={17} strokeWidth={2} />
                  </button>
                )}
              </form>

              <div className={styles.chatFooter}>
                <span className={styles.footerMark}>
                  <BotMessageSquare size={12} strokeWidth={1.8} />
                </span>
                TradeX Knowledge Base
              </div>
            </>
          )}
        </section>
      )}

      {!isOpen && (
        <button
          type="button"
          className={styles.chatLauncher}
          onClick={() => {
            setIsOpen(true);
            setIsMinimized(false);
          }}
          aria-label="Open TradeX AI Assistant"
          aria-expanded={false}
          title="TradeX AI Assistant"
        >
          <BotMessageSquare size={24} strokeWidth={1.8} />
          <span className={styles.launcherStatus} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
