// config.js - every setting for Career Compass lives here.

export const CONFIG = {
  // --- Which model backend ---
  // "ollama" = local model on this computer (no API key, nothing leaves the machine)
  // "gemini" = Google Gemini API (needs an API key; use this for a deployed site)
  PROVIDER: "gemini",

  // --- Ollama (local) ---
  OLLAMA_URL: "http://127.0.0.1:11434",
  // gemma4:26b needs about 18 GB of free memory: a Mac with 32 GB or more.
  // On a 16 GB Mac use "gemma4:12b". Install with: ollama pull gemma4:26b
  OLLAMA_MODEL: "gemma4:26b",
  // Context window in tokens. Must fit the whole prompt (it grows with the chat).
  // Bigger = more memory. 8192 fits a full session of this app.
  OLLAMA_NUM_CTX: 8192,
  // Keep the model in memory between calls (Ollama's default is only 5 minutes).
  OLLAMA_KEEP_ALIVE: "30m",
  // Ask Ollama to force syntactically valid JSON on steps that expect JSON.
  OLLAMA_JSON_FORMAT: true,
  // Thinking before answering: false = off (much faster), true = on,
  // a level such as "low" for models that support it, or null = model default.
  OLLAMA_THINK: false,

  // --- Gemini (cloud) ---
  // Speed first: Flash-Lite is the fastest Gemini model. For better answers
  // (but slower), use "gemini-3.6-flash".
  GEMINI_MODEL: "gemini-3.5-flash-lite",
  // "minimal" | "low" | "medium" | "high", or null for the model's default.
  // "minimal" = fastest. "low" thinks a little first: slower, sometimes better.
  GEMINI_THINKING_LEVEL: "minimal",

  // --- Shared model settings ---
  // Set to a number (e.g. 0.7) to send it with every call. null = model default.
  TEMPERATURE: null,
  // Maximum reply length in tokens (Ollama: num_predict, Gemini: maxOutputTokens).
  MAX_TOKENS: 8192,
  // If a call takes longer than this, cancel it and try again once automatically;
  // if that is also too slow, show an error with a Retry button.
  // 15 s suits Gemini. For Ollama use 120000: it loads the model on the first call.
  REQUEST_TIMEOUT_MS: 15000,
  // When the API is busy (429/500/503), wait this long before each automatic retry.
  AUTO_RETRY_DELAYS_MS: [1000, 2000, 4000],
  // If the API asks for a longer wait than this, show the error instead of waiting.
  MAX_AUTO_RETRY_WAIT_MS: 5000,

  // --- Debug ---
  SHOW_DEBUG_TOOLS: false, // workflow log panel + "Re-run path suggestions"

  // --- Input limits (validated in code) ---
  MAX_MESSAGE_CHARS: 2000,
  MAX_DEGREE_CHARS: 100,
  MAX_ATTRIBUTE_CHARS: 200,
  MIN_QUOTE_CHARS: 8,

  // --- Loops ---
  // How many times a step may try again when its answer fails the checks.
  // Lower = faster. Extraction keeps the items that passed; paths keep the
  // valid ones. Raise these (up to 3) for better quality.
  MAX_EXTRACT_ATTEMPTS: 1,
  MAX_PATH_ATTEMPTS: 2,

  // --- Workflow 3 ---
  MIN_ATTRIBUTES_FOR_PATHS: 3,
  MAX_MENTOR_QUESTIONS: 8,
  MIN_PATHS: 3,
  MAX_PATHS: 4,
};
