import type { AssistantMessageEventStream } from "@mariozechner/pi-ai";
import { createAssistantMessageEventStream } from "@mariozechner/pi-ai";
import { isToolProtocolFragment } from "../tool-protocol-sanitizer.js";

const STREAM_GUARD_FLAG = Symbol.for("hana.piSdk.streamGuardInstalled");

/**
 * Backoff schedule used by session-runtime when automatically retrying transient
 * stream failures. At most the first two entries are used for 2 retry attempts.
 */
export const STREAM_RETRY_DELAYS_MS = [1500, 4000, 8000] as const;

/**
 * Idle chunk watchdog default: 120s without ANY stream event. The timer resets on
 * every chunk/event (including thinking deltas), so long reasoning streams that keep
 * producing tokens are never killed; only silently stalled sockets trip it.
 */
export const STREAM_IDLE_TIMEOUT_MS = 120_000;
export const STREAM_IDLE_STALL_PREFIX = "idle stream stall";

const PERMANENT_STREAM_ERROR_PATTERNS = [
  /\babort(?:ed|ing|error)?\b/i,
  /\bcancel(?:led|ed|ing)?\b/i,
  /(?:^|[\s(:])(?:http\s*)?(?:400|401|403)(?:$|[\s),:])/i,
  /invalid[_\s-]?api[_\s-]?key/i,
  /(?:invalid|expired|missing|no)\s+api[_\s-]?key/i,
  /authentication|unauthorized|forbidden|permission\s+denied/i,
  /context\s+(?:length|window)|maximum\s+context|too\s+many\s+tokens/i,
];

const TRANSIENT_STREAM_ERROR_PATTERNS = [
  /timeout|timed\s*out|time\s*out|etimedout/i,
  /econnreset|econnrefused|epipe|enotfound|eai_again|ehostunreach|enetunreach/i,
  /socket\s+hang\s+up|connection\s+(?:reset|lost|error|refused|closed)|network\s+(?:error|unreachable|timeout)|fetch\s+failed/i,
  /terminated|premature\s+close|incomplete\s+chunked|chunked\s+encoding|stream\s+(?:closed|ended|interrupted|disconnected|stalled)/i,
  /idle\s+stream\s+stall|stream\s+stall|no\s+(?:new\s+)?chunks?|ended\s+without/i,
  /(?:^|[\s(:])(?:http\s*|status\s*)?(?:429|500|502|503|504|529)(?:$|[\s),:])/i,
  /rate[_\s-]?limit|too\s+many\s+requests|overloaded|service[_\s-]?unavailable|bad\s+gateway|gateway\s+time[_\s-]?out|server[_\s-]?error|internal\s+server\s+error/i,
  /reset\s+before\s+headers|http2\s+request\s+did\s+not\s+get\s+a\s+response|other\s+side\s+closed|websocket[_\s-]?(?:closed|error)|upstream[_\s-]?connect/i,
];

/**
 * Classify whether a stream error message is a transient network/provider hiccup
 * worth retrying. Permanent failures (400/401/403, invalid key, auth, abort, context
 * overflow) are explicitly excluded so we never retry non-recoverable requests.
 */
export function isTransientStreamError(errMessage: string): boolean {
  const msg = String(errMessage ?? "").trim();
  if (!msg) return false;
  for (const pattern of PERMANENT_STREAM_ERROR_PATTERNS) {
    if (pattern.test(msg)) return false;
  }
  for (const pattern of TRANSIENT_STREAM_ERROR_PATTERNS) {
    if (pattern.test(msg)) return true;
  }
  return false;
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new Error("Request was aborted."));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("Request was aborted."));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

export function installAssistantStreamGuard(session) {
  const agent = session?.agent;
  if (!agent || typeof agent.streamFn !== "function" || agent[STREAM_GUARD_FLAG]) return;
  const originalStreamFn = agent.streamFn;
  agent.streamFn = async (model, context, options) => {
    const signal = options?.signal as AbortSignal | undefined;
    const inner = await raceWithAbort(Promise.resolve(originalStreamFn(model, context, options)), signal);
    return guardAssistantMessageStream(inner, { signal });
  };
  agent[STREAM_GUARD_FLAG] = true;
}

export function guardAssistantMessageStream(
  inner,
  options: { idleTimeoutMs?: number; signal?: AbortSignal } = {},
) {
  const outer: AssistantMessageEventStream = createAssistantMessageEventStream();
  const state = createGuardState();
  const signal = options?.signal;
  const idleTimeoutMs =
    typeof options?.idleTimeoutMs === "number" && options.idleTimeoutMs > 0
      ? options.idleTimeoutMs
      : STREAM_IDLE_TIMEOUT_MS;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;

  const clearIdleTimer = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const cleanupSignal = () => {
    if (signal) {
      signal.removeEventListener("abort", onAbort);
    }
  };

  const closeInnerBestEffort = () => {
    try {
      const iter = inner?.[Symbol.asyncIterator]?.();
      if (iter && typeof iter.return === "function") {
        void Promise.resolve(iter.return()).catch(() => {});
      }
    } catch {
      /* ignore inner close errors on abort/stall */
    }
  };

  const finishWithTerminalError = (reason: "error" | "aborted", err: Error) => {
    if (state.finished) return;
    state.finished = true;
    clearIdleTimer();
    cleanupSignal();
    closeInnerBestEffort();
    try {
      outer.push({
        type: "error",
        reason,
        error: createErrorMessage(err, reason),
      });
    } catch {
      /* ignore listener errors */
    }
    try {
      outer.end();
    } catch {
      /* ignore duplicate end */
    }
  };

  const onAbort = () => {
    finishWithTerminalError("aborted", new Error("Request was aborted."));
  };

  const armIdleTimer = () => {
    clearIdleTimer();
    if (!idleTimeoutMs || state.finished) return;
    idleTimer = setTimeout(() => {
      finishWithTerminalError(
        "error",
        new Error(
          `${STREAM_IDLE_STALL_PREFIX}: no stream chunks received for ${Math.round(idleTimeoutMs / 1000)}s`,
        ),
      );
    }, idleTimeoutMs);
    idleTimer.unref?.();
  };

  if (signal?.aborted) {
    onAbort();
    return outer;
  }
  if (signal) {
    signal.addEventListener("abort", onAbort, { once: true });
  }

  armIdleTimer();

  void (async () => {
    try {
      for await (const event of inner) {
        if (state.finished) break;
        // Every event (text/thinking delta, tool call chunk, usage update) renews the idle lease.
        armIdleTimer();
        for (const guarded of guardStreamEvent(event, state)) {
          if (state.finished) break;
          outer.push(guarded);
        }
      }
    } catch (error) {
      if (!state.finished) {
        const isAbort = Boolean(signal?.aborted) || /\babort(?:ed|ing|error)?\b/i.test(error instanceof Error ? error.message : String(error));
        finishWithTerminalError(isAbort ? "aborted" : "error", error instanceof Error ? error : new Error(String(error)));
      }
    } finally {
      clearIdleTimer();
      cleanupSignal();
      if (!state.finished) {
        state.finished = true;
      }
      try {
        outer.end();
      } catch {
        /* ignore duplicate end */
      }
    }
  })();

  return outer;
}

function createGuardState() {
  return {
    invalidToolCalls: new Map(),
    finished: false,
  };
}

function guardStreamEvent(event, state) {
  if (!event || typeof event !== "object") return [];
  if (event.type === "toolcall_start" || event.type === "toolcall_delta") {
    const toolCall = toolCallFromEvent(event);
    if (isEmptyNameToolCall(toolCall)) {
      bufferInvalidToolCallEvent(state, event, toolCall);
      return [];
    }
    return [{ ...event, partial: sanitizeAssistantMessage(event.partial, state) }];
  }
  if (event.type === "toolcall_end") {
    const toolCall = toolCallFromEvent(event);
    if (isEmptyNameToolCall(toolCall)) {
      bufferInvalidToolCallEvent(state, event, toolCall);
      const text = recoverInvalidToolCallText(toolCall, getBufferedInvalidToolCallText(state, event, toolCall));
      if (!text) return [];
      recordRecoveredInvalidToolCallText(state, event, toolCall, text);
      const partial = sanitizeAssistantMessage(event.partial, state);
      const contentIndex = Math.max(0, partial.content.length - 1);
      return [
        { type: "text_start", contentIndex, partial },
        { type: "text_delta", contentIndex, delta: text, partial },
        { type: "text_end", contentIndex, content: text, partial },
      ];
    }
    return [{ ...event, partial: sanitizeAssistantMessage(event.partial, state) }];
  }
  if (event.type === "done") {
    return [{ ...event, message: sanitizeAssistantMessage(event.message, state) }];
  }
  if (event.type === "error") {
    return [{ ...event, error: sanitizeAssistantMessage(event.error, state) }];
  }
  if ("partial" in event) {
    return [{ ...event, partial: sanitizeAssistantMessage(event.partial, state) }];
  }
  return [event];
}

function toolCallFromEvent(event) {
  if (event.toolCall?.type === "toolCall") return event.toolCall;
  const content = event.partial?.content;
  if (Array.isArray(content) && typeof event.contentIndex === "number") {
    return content[event.contentIndex];
  }
  return null;
}

function isEmptyNameToolCall(block) {
  return block?.type === "toolCall" && String(block.name || "").trim().length === 0;
}

export function sanitizeAssistantMessage(message, state = null) {
  if (!message || !Array.isArray(message.content)) return message;
  const content = [];
  message.content.forEach((block, index) => {
    if (isEmptyNameToolCall(block)) {
      appendTextBlock(content, recoverInvalidToolCallText(block, getRecoveredInvalidToolCallText(state, block, index)));
      return;
    }
    content.push(block);
  });
  return { ...message, content };
}

function appendTextBlock(content, text) {
  if (!text) return;
  const last = content[content.length - 1];
  if (last?.type === "text") {
    last.text += text;
    return;
  }
  content.push({ type: "text", text });
}

function recoverInvalidToolCallText(block, bufferedText = "") {
  const raw = bufferedText || rawPartialArgs(block);
  const parsed = parseJsonLike(raw);
  const fromParsed = recoverTextFromValue(parsed ?? block?.arguments);
  if (fromParsed) return fromParsed;

  const text = raw.trim();
  if (!text) return "";
  if (text.startsWith("{") || text.startsWith("[")) return "";
  // 工具协议碎片：是失败的工具调用，不是 prose，丢弃（不回写成可见文本）。
  if (isToolProtocolFragment(text)) return "";
  return raw;
}

function rawPartialArgs(block) {
  return typeof block?.partialArgs === "string" ? block.partialArgs : "";
}

function invalidToolCallKey(event, block) {
  if (block?.id) return `id:${block.id}`;
  if (typeof event?.contentIndex === "number") return `index:${event.contentIndex}`;
  return "index:0";
}

function invalidToolCallIndex(event) {
  return typeof event?.contentIndex === "number" ? event.contentIndex : 0;
}

function getInvalidToolCallState(state, event, block) {
  if (!state) return null;
  const key = invalidToolCallKey(event, block);
  const existing = state.invalidToolCalls.get(key);
  if (existing) return existing;
  const entry = {
    raw: "",
    lastPartialArgs: "",
    contentIndex: invalidToolCallIndex(event),
    recoveredText: "",
  };
  state.invalidToolCalls.set(key, entry);
  return entry;
}

function bufferInvalidToolCallEvent(state, event, block) {
  const entry = getInvalidToolCallState(state, event, block);
  if (!entry) return;
  if (typeof event?.delta === "string") {
    entry.raw += event.delta;
    const partial = rawPartialArgs(block);
    if (partial) entry.lastPartialArgs = partial;
    return;
  }

  const partial = rawPartialArgs(block);
  if (!partial) return;
  if (partial.startsWith(entry.lastPartialArgs)) {
    entry.raw += partial.slice(entry.lastPartialArgs.length);
  } else if (!entry.raw.endsWith(partial)) {
    entry.raw += partial;
  }
  entry.lastPartialArgs = partial;
}

function getBufferedInvalidToolCallText(state, event, block) {
  const entry = getInvalidToolCallState(state, event, block);
  return entry?.raw || "";
}

function recordRecoveredInvalidToolCallText(state, event, block, text) {
  const entry = getInvalidToolCallState(state, event, block);
  if (entry) entry.recoveredText = text;
}

function getRecoveredInvalidToolCallText(state, block, index) {
  if (!state) return "";
  if (block?.id) {
    const byId = state.invalidToolCalls.get(`id:${block.id}`)?.recoveredText;
    if (byId) return byId;
  }
  return state.invalidToolCalls.get(`index:${index}`)?.recoveredText || "";
}

function recoverTextFromValue(value) {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  for (const key of ["text", "content", "message", "body", "input"]) {
    if (typeof value[key] === "string") return value[key];
  }
  return "";
}

function parseJsonLike(raw) {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!text || (!text.startsWith("{") && !text.startsWith("[") && !text.startsWith("\""))) {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function createErrorMessage(error, stopReason: "error" | "aborted" = "error") {
  return {
    role: "assistant" as const,
    content: [] as any[],
    api: "unknown",
    provider: "unknown",
    model: "unknown",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    errorMessage: error instanceof Error ? error.message : String(error),
    timestamp: Date.now(),
  };
}
