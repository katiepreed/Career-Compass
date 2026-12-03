// llm.js - the one function that calls the model.
// PROVIDER in config.js picks the backend:
//   "ollama" - a local model through Ollama (no API key, nothing leaves the computer)
//   "gemini" - the Google Gemini API (needs an API key)

import { CONFIG } from "./config.js";

const AUTO_RETRY_STATUSES = [429, 500, 503]; // rate limit, server error, overloaded
// Waits between automatic retries come from CONFIG.AUTO_RETRY_DELAYS_MS. If the
// API says how long to wait (Retry-After header or Gemini's retryDelay), that is
// used instead, unless it is longer than CONFIG.MAX_AUTO_RETRY_WAIT_MS.

// The Gemini API key lives only in this variable: never stored, logged or exported.
let apiKey = "";
export function setApiKey(key) {
  apiKey = key;
}

export const needsApiKey = () => CONFIG.PROVIDER === "gemini";

/**
 * Ollama only: load the model into memory in the background (a request with
 * no messages), so the first real call doesn't pay the loading time.
 * Returns { ok, ms, error }. Never throws.
 */
export async function warmUp() {
  if (CONFIG.PROVIDER !== "ollama") return { ok: true, ms: 0, skipped: true };
  const t0 = performance.now();
  try {
    const res = await fetch(`${CONFIG.OLLAMA_URL}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: CONFIG.OLLAMA_MODEL,
        messages: [],
        keep_alive: CONFIG.OLLAMA_KEEP_ALIVE,
        options: { num_ctx: CONFIG.OLLAMA_NUM_CTX }, // same as real calls, so it isn't reloaded
      }),
    });
    return {
      ok: res.ok,
      ms: Math.round(performance.now() - t0),
      error: res.ok ? null : `HTTP ${res.status}`,
    };
  } catch (e) {
    return {
      ok: false,
      ms: Math.round(performance.now() - t0),
      error: e.message,
    };
  }
}

/** "ollama: gemma4:26b" - shown in the log. */
export function modelLabel() {
  return CONFIG.PROVIDER === "gemini"
    ? `gemini: ${CONFIG.GEMINI_MODEL}`
    : `ollama: ${CONFIG.OLLAMA_MODEL}`;
}

/** API/network failure with a readable message for the student. */
export class LlmError extends Error {
  constructor(message, status = null) {
    super(message);
    this.name = "LlmError";
    this.status = status;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Call the model once.
 *   system: system prompt text, or null for none
 *   user:   the filled prompt, sent as a single user message
 *   json:   true for steps that expect JSON (Ollama and Gemini then force valid JSON)
 * Returns { text, model, finishReason }.
 */
export async function callLLM({ system, user, json = false }) {
  const request =
    CONFIG.PROVIDER === "gemini"
      ? geminiRequest(system, user, json)
      : ollamaRequest(system, user, json);

  let res = await sendWithTimeoutRetry(request);
  // 429 / 500 / 503: retry automatically, waiting longer each time
  for (const backoff of CONFIG.AUTO_RETRY_DELAYS_MS || []) {
    if (!AUTO_RETRY_STATUSES.includes(res.status)) break;
    const asked = await requestedWaitMs(res.clone());
    if (asked !== null && asked > CONFIG.MAX_AUTO_RETRY_WAIT_MS) break;
    await sleep(asked ?? backoff);
    res = await sendWithTimeoutRetry(request);
  }
  if (!res.ok) throw new LlmError(await readableError(res), res.status);

  const data = await res.json();
  const result =
    CONFIG.PROVIDER === "gemini" ? readGemini(data) : readOllama(data);

  if (result.text.trim() === "") {
    const hint = /max_tokens|length/i.test(result.finishReason)
      ? " Try a higher MAX_TOKENS in config.js."
      : "";
    throw new LlmError(
      `The model returned no text (reason: ${result.finishReason}).${hint}`,
      res.status,
    );
  }
  return result;
}

// ---------------------------------------------------------------------------
// Ollama (POST /api/chat)
// ---------------------------------------------------------------------------

function ollamaRequest(system, user, json) {
  const messages = [];
  if (system) messages.push({ role: "system", content: system });
  messages.push({ role: "user", content: user });

  const options = {
    num_predict: CONFIG.MAX_TOKENS,
    num_ctx: CONFIG.OLLAMA_NUM_CTX,
  };
  if (typeof CONFIG.TEMPERATURE === "number")
    options.temperature = CONFIG.TEMPERATURE;

  const body = {
    model: CONFIG.OLLAMA_MODEL,
    messages,
    stream: false,
    options,
    keep_alive: CONFIG.OLLAMA_KEEP_ALIVE,
  };
  if (json && CONFIG.OLLAMA_JSON_FORMAT) body.format = "json"; // forces syntactically valid JSON
  if (CONFIG.OLLAMA_THINK !== null) body.think = CONFIG.OLLAMA_THINK;

  return {
    url: `${CONFIG.OLLAMA_URL}/api/chat`,
    headers: { "content-type": "application/json" },
    body,
  };
}

function readOllama(data) {
  // Thinking (if any) arrives in message.thinking and is ignored. Some models
  // put <think>...</think> inside the text instead, so strip that too.
  const text = String(data.message?.content ?? "")
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .trim();
  return {
    text,
    model: data.model || CONFIG.OLLAMA_MODEL,
    finishReason: data.done_reason || "unknown",
    timing: ollamaTiming(data),
  };
}

/** Where the time went, from Ollama's own counters (nanoseconds -> ms). */
function ollamaTiming(data) {
  const ms = (ns) => (typeof ns === "number" ? Math.round(ns / 1e6) : null);
  const outputMs = ms(data.eval_duration);
  return {
    load_ms: ms(data.load_duration), // loading the model into memory
    prompt_tokens: data.prompt_eval_count ?? null, // size of the prompt
    prompt_ms: ms(data.prompt_eval_duration), // reading the prompt
    output_tokens: data.eval_count ?? null, // includes any thinking tokens
    output_ms: outputMs, // writing the reply
    output_tokens_per_s:
      data.eval_count && outputMs
        ? Math.round((data.eval_count / outputMs) * 1000)
        : null,
    thinking_chars: (data.message?.thinking || "").length,
  };
}

// ---------------------------------------------------------------------------
// Gemini (POST /v1beta/models/{model}:generateContent)
// ---------------------------------------------------------------------------

function geminiRequest(system, user, json) {
  const body = {
    contents: [{ role: "user", parts: [{ text: user }] }],
    generationConfig: { maxOutputTokens: CONFIG.MAX_TOKENS },
  };
  // JSON steps: ask Gemini for valid JSON only, so a malformed reply doesn't
  // cost an extra call.
  if (json) body.generationConfig.responseMimeType = "application/json";
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  if (typeof CONFIG.TEMPERATURE === "number")
    body.generationConfig.temperature = CONFIG.TEMPERATURE;
  if (CONFIG.GEMINI_THINKING_LEVEL)
    body.generationConfig.thinkingConfig = {
      thinkingLevel: CONFIG.GEMINI_THINKING_LEVEL,
    };

  return {
    url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(CONFIG.GEMINI_MODEL)}:generateContent`,
    // Key in a header, not the URL, so it never appears in request URLs.
    headers: { "x-goog-api-key": apiKey, "content-type": "application/json" },
    body,
  };
}

function readGemini(data) {
  const candidate = (data.candidates || [])[0];
  // Join the text parts; skip "thought" parts from thinking models.
  const text = (candidate?.content?.parts || [])
    .filter((p) => typeof p.text === "string" && !p.thought)
    .map((p) => p.text)
    .join("");
  return {
    text,
    model: data.modelVersion || CONFIG.GEMINI_MODEL,
    finishReason:
      candidate?.finishReason || data.promptFeedback?.blockReason || "unknown",
  };
}

// ---------------------------------------------------------------------------
// Shared: send with a timeout, readable errors
// ---------------------------------------------------------------------------

/** send(), but if it times out, try once more before giving up. */
async function sendWithTimeoutRetry(request) {
  try {
    return await send(request);
  } catch (e) {
    if (!e.timedOut) throw e;
    return await send(request);
  }
}

async function send({ url, headers, body }) {
  // Abort the request if it takes longer than REQUEST_TIMEOUT_MS.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONFIG.REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (e) {
    if (e.name === "AbortError") {
      const err = new LlmError(
        `No reply from the model after ${Math.round(CONFIG.REQUEST_TIMEOUT_MS / 1000)} seconds. Please retry.`,
        null,
      );
      err.timedOut = true;
      throw err;
    }
    if (CONFIG.PROVIDER === "ollama") {
      throw new LlmError(
        `Could not reach Ollama at ${CONFIG.OLLAMA_URL}. Check that Ollama is running (open the Ollama app, or run "ollama serve" in a terminal). ` +
          `If it is running, this page's address may not be allowed: see OLLAMA_ORIGINS in the README.`,
        null,
      );
    }
    throw new LlmError(
      "Could not reach the Gemini API. Check your internet connection.",
      null,
    );
  } finally {
    clearTimeout(timer);
  }
}

/** How long the API asked us to wait, in ms, or null if it didn't say. Never throws. */
async function requestedWaitMs(res) {
  const header = Number(res.headers.get("retry-after"));
  if (header > 0) return header * 1000;
  try {
    const j = await res.json();
    // Gemini: error.details[] holds { "@type": "...RetryInfo", retryDelay: "13s" }
    for (const d of j?.error?.details || []) {
      const m = /^([\d.]+)s$/.exec(String(d?.retryDelay || ""));
      if (m) return Math.ceil(Number(m[1]) * 1000);
    }
  } catch {
    /* not JSON */
  }
  return null;
}

async function readableError(res) {
  let detail = "";
  try {
    const j = await res.json();
    detail = typeof j?.error === "string" ? j.error : j?.error?.message || "";
  } catch {
    /* not JSON */
  }
  const s = res.status;

  if (CONFIG.PROVIDER === "ollama") {
    if (s === 404 && /not found/i.test(detail)) {
      return `The model "${CONFIG.OLLAMA_MODEL}" is not installed. In a terminal, run: ollama pull ${CONFIG.OLLAMA_MODEL}`;
    }
    if (s === 403)
      return "Ollama refused this page's address (403). Set OLLAMA_ORIGINS: see the README.";
    if (/think/i.test(detail))
      return `Ollama: ${detail}. Set OLLAMA_THINK to null in config.js.`;
    return `Ollama returned an error (${s})${detail ? ": " + detail : "."}`;
  }

  if (/api key/i.test(detail) || s === 401)
    return "The API key was not accepted. Use Start over to enter a different key.";
  if (s === 403)
    return `This API key is not allowed to make this request (403)${detail ? ": " + detail : "."}`;
  if (s === 404)
    return `Model "${CONFIG.GEMINI_MODEL}" was not found (404). Check GEMINI_MODEL in config.js.`;
  if (s === 429) {
    if (/per.?day|daily/i.test(detail)) {
      return "Today's API quota for this project is used up (429). It resets at midnight Pacific time, or turn on billing in Google AI Studio.";
    }
    return `The API rate limit was reached (429), even after several retries. Wait a minute, then retry.${detail ? " Details: " + detail : ""}`;
  }
  if (s === 500 || s === 503)
    return `The API is overloaded or unavailable (${s}), even after several retries. Please retry.`;
  return `The API returned an error (${s})${detail ? ": " + detail : "."}`;
}
