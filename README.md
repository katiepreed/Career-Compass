# Career Compass

A career-mentor chat app for university students. It is plain HTML, CSS and
vanilla JavaScript, with no build step and no dependencies. The browser calls
the model directly. `PROVIDER` in `config.js` chooses between:

- **`"ollama"`** (the default): a local model running on this computer
  through Ollama. It needs no API key, and nothing leaves the machine.
- **`"gemini"`**: the Google Gemini API. It needs an API key. Use this for a
  deployed site that participants open on their own devices.

## Run it locally with Ollama

1. Install Ollama from ollama.com and open the Ollama app.
2. Download the model, once:
   ```bash
   ollama pull gemma4:26b
   ```
   `gemma4:26b` needs about 18 GB of free memory, so use it on a Mac with
   32 GB or more. On a 16 GB Mac, pull `gemma4:12b` instead and set
   `OLLAMA_MODEL: "gemma4:12b"` in `config.js`. To check your memory, open the
   Apple menu and choose About This Mac.
3. Start the app:
   ```bash
   cd career-compass
   python3 -m http.server 8000
   ```
   Then open <http://localhost:8000>. The start screen has no key field.

You need the local server because the browser fetches the prompt files.
Opening `index.html` directly as a file won't work.

When a session starts, the app loads the model in the background while the
student reads the opening message. It keeps the model in memory for
`OLLAMA_KEEP_ALIVE` (30 minutes).

**If it's slow:**

- Each Ollama call in the workflow log shows where the time went: load time,
  prompt size and speed, output tokens per second, and any thinking.
- In a terminal, run `ollama ps` while the app is working. `PROCESSOR` should
  say `100% GPU`. A CPU/GPU split means the model doesn't fit in memory and
  will be very slow. Use a smaller model such as `gemma4:12b`, or close other
  apps.

**Browser access to Ollama.** By default, Ollama accepts browser requests
from `localhost` and `127.0.0.1` pages on any port, so
`http://localhost:8000` works without setup. Any other address, such as a
deployed site, has to be added to Ollama's allowed origins, for example:

```bash
launchctl setenv OLLAMA_ORIGINS "https://your-site.example"
```

Then quit and reopen the Ollama app.

**Tests:** open <http://localhost:8000/tests.html>. The page title shows
`PASS n/n` or `FAIL n/n`.

## Deploy as a static site (user testing)

1. In `config.js`, set `PROVIDER: "gemini"` and `SHOW_DEBUG_TOOLS: false`.
   A deployed site can't use Ollama: each participant's browser would look
   for Ollama on their own computer. You need a Gemini API key from Google AI
   Studio (aistudio.google.com).
2. Upload the whole folder unchanged to any static host. For example:
   - GitHub Pages: push the folder to a repo, then go to Settings → Pages →
     Deploy from branch.
   - Netlify: drag the folder onto app.netlify.com/drop.
   - Cloudflare Pages, or your university web space.

   All paths are relative, so serving from a sub-path works.

3. For each session, the facilitator pastes the API key on the start screen.
   "Download log" stays available in the header and on the summary screen
   even when debug tools are off.

**About the API key.** The browser sends the key directly to Google, in the
`x-goog-api-key` header (never in the URL). Anyone with access to that browser
can see the key in DevTools during the session. For testing:

- Use a dedicated key in its own Google Cloud project, with a budget alert or
  quota limit.
- Optionally restrict the key to your deployed site's domain (HTTP referrer
  restriction) in the Google Cloud console.
- Have the facilitator type the key in.
- Revoke the key after the study.

The key is never written to a file, the log or storage.

## Where to edit prompts

All prompt wording lives in `prompts/*.md`. Each file is fetched fresh on
every call, so you can save a file and the next call uses it without a
restart. Things to know:

- Anything inside `<!-- ... -->` is removed before the prompt is sent, so you
  can keep notes in comments.
- Placeholders look like `{name}`, where the name is lower-case letters and
  underscores. Other braces, such as JSON examples, are left alone.
- If a file uses a placeholder the step doesn't provide, or a file is missing,
  the app shows an error naming the file and placeholder. Fix the file and
  press Retry.
- In the workflow log, each call's "Details" lists any provided placeholders
  your file doesn't use. This catches a forgotten `{validation_feedback}`.

| File                           | Step                                                                               | Placeholders                                                                               |
| ------------------------------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `system.md`                    | System prompt for answer_question, next_question, suggest_paths, summarise_session | degree                                                                                     |
| `opening_message.md`           | Shown verbatim (comments removed)                                                  | none                                                                                       |
| `classify_message.md`          | W1 classify                                                                        | student_message, history, profile                                                          |
| `answer_question.md`           | W1 "question" route                                                                | student_message, history, profile, degree                                                  |
| `extract_attributes.md`        | W2a extract                                                                        | student_message, message_label, history, profile, rejected_attributes, validation_feedback |
| `check_profile_sufficiency.md` | W3a                                                                                | profile, history                                                                           |
| `next_question.md`             | W3b                                                                                | profile, rejected_attributes, history, degree                                              |
| `suggest_paths.md`             | W3c (no history, on purpose)                                                       | profile, degree, validation_feedback                                                       |
| `summarise_session.md`         | W4                                                                                 | profile, paths, reactions, history, degree                                                 |

`classify_message`, `extract_attributes` and `check_profile_sufficiency` are
sent with no system prompt.

For steps that have a `{student_message}`, `{history}` contains only the
messages before it. In W3 and W4, `{history}` is the whole conversation so
far. Path cards and "Profile updated" notes are never part of `{history}`.

## Files

| File            | What it does                                                                                                                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `index.html`    | Start, session and summary screens, plus the log drawer                                                                                                                                                                        |
| `style.css`     | All styling                                                                                                                                                                                                                    |
| `app.js`        | UI only: rendering, buttons, inputs. All text is rendered with `textContent`                                                                                                                                                   |
| `workflow.js`   | Session state (one object), phases, Workflows 0–4, retry loops, logging, export. No DOM code                                                                                                                                   |
| `validators.js` | Pure checks: quote matching, ID/citation checks, path limits, JSON parsing and shape checks                                                                                                                                    |
| `llm.js`        | The single model call, for Ollama (`/api/chat`) or Gemini (`generateContent`). Auto-retries once on 429/500/503 after 2 seconds, times out after `REQUEST_TIMEOUT_MS`, skips thinking text, and keeps the Gemini key in memory |
| `prompts.js`    | Fetch (`no-store`), strip comments, fill placeholders, raise errors for missing files or placeholders                                                                                                                          |
| `config.js`     | All settings                                                                                                                                                                                                                   |
| `tests.html`    | Browser tests for validators.js, prompts.js and the formatters, plus a check that every real prompt file fills with the code's variables                                                                                       |

## Where each workflow step is in the code (`workflow.js`)

- **W0 Start:** `startSession`.
- **W1 Routing:** `sendStudentMessage` and `classify`.
- **W2 Prompt chaining:** `extractAndUpdateProfile` covers 2a extract, 2b
  check and 2c regenerate. `applyExtraction` is 2d.
- **Human checkpoint, profile panel:** `editAttribute` and
  `setAttributeStatus`.
- **W3:** `workflow3` covers 3a sufficiency and 3b next question.
  `suggestPaths` is 3c evaluator-optimizer.
- **Human checkpoint, reactions:** `setReaction`. Once every path has a
  reaction, the student presses "Submit feedback and see summary" under the
  path cards (`submitPathFeedback`), which starts W4. "End session" still
  ends the session without reacting to every path.
- **W4 Summarise:** `endSession`.
- **Debug re-run:** `debugRerunPaths` reuses `suggestPaths` but never touches
  `state.paths` or the chat.

**Errors.** If an API call or a prompt file fails, the workflow pauses on that
step and shows a Retry button. Retry re-runs only that step, then the workflow
continues. The student's message is already in state, so nothing is lost.

## Log format

"Download log" saves `session_<timestamp>.json` with three parts:
`config`, `log` (every event in order) and `final_state` (messages, profile
with history, paths, reactions, summary).

Each `llm_call` entry contains:

- `workflow`, `step` and `prompt_files`
- `filled_system`, `filled_prompt` and `raw_response`
- `parsed`, `decision` and `validation`
- `attempt` and `json_retry`
- `provider`, `model`, `finish_reason`, `timestamp` and `duration_ms`
- `timing` (Ollama only): `load_ms`, prompt tokens and time, output tokens
  and speed, and thinking length

The other event types are:

- `student_message`
- `profile_change` (with `by`, `before` and `after`)
- `path_reaction`
- `feedback_submitted` (the reactions sent with "Submit feedback")
- `session_end_requested` (with `trigger`: `feedback_submitted` or
  `end_session_button`)
- `phase_change`
- `decision` (a sufficiency check skipped below the minimum)
- `forced_decision`
- `fallback`
- `error` and `manual_retry`
- `mentor_question`
- `paths_shown`
- `debug_rerun_result`
- `model_warmup`

## Settings worth knowing (`config.js`)

- **`PROVIDER`**: `"ollama"` or `"gemini"`. Each log entry records which one
  was used.
- **`OLLAMA_MODEL`** defaults to `gemma4:26b`, Google's open model family
  (Gemma is the open relative of Gemini). Any model you have pulled works.
  Expect more retries and fallbacks than with Gemini: local models are less
  reliable at exact quotes and citing only real IDs. The log shows how often
  that happens.
- **`OLLAMA_JSON_FORMAT`** (`true`) asks Ollama to force syntactically valid
  JSON on the JSON steps. The code still checks the content.
- **`OLLAMA_NUM_CTX`** (8192) is the context window, which is enough for a
  full session. Larger values use more memory. If very long chats lose
  earlier messages, raise it.
- **`OLLAMA_KEEP_ALIVE`** (`"30m"`) is how long the model stays in memory
  after the last call. Ollama's default is 5 minutes.
- **`OLLAMA_THINK`** is `false`, so thinking is off, which is much faster.
  Set `true` or a level for more reasoning, or `null` for the model's
  default. If a model rejects the setting, the error message says so.
- **`GEMINI_MODEL`** defaults to `gemini-3.6-flash`.
- **`GEMINI_THINKING_LEVEL`** is `"low"`. Gemini 3 models default to
  `"high"`, which is slow.
- **`TEMPERATURE`** is `null`, so the model's default is used.
- **`MAX_TOKENS`** (8192) is sent as `num_predict` to Ollama and as
  `maxOutputTokens` to Gemini.
- **`REQUEST_TIMEOUT_MS`** (120000): a call that takes longer than this is
  stopped, and the student sees an error with a Retry button. It is generous
  because Ollama's first call has to load the model.
- **Errors:** if Ollama isn't running or the model isn't installed, the error
  message says what to do. A reply with no text shows an error with a Retry
  button.
- **Limits and loop counts:** `MIN_QUOTE_CHARS`, `MAX_*_ATTEMPTS`,
  `MIN_ATTRIBUTES_FOR_PATHS`, `MAX_MENTOR_QUESTIONS`, `MIN_PATHS` and
  `MAX_PATHS`.

## Fairness

The app has no fields or state for protected characteristics. Path
suggestions get only the profile and the degree, with no chat history. Every
shown path cites active profile IDs, which code checks before the path is
displayed.
