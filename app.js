// app.js - UI only: rendering, button handlers, reading inputs.
// All student and model text is rendered with textContent / text nodes,
// never innerHTML.

import { CONFIG } from "./config.js";
import * as W from "./workflow.js";
import { setApiKey, needsApiKey } from "./llm.js";
import { findQuoteRange } from "./validators.js";

// ---------------------------------------------------------------------------
// Small DOM helper. Strings passed as children become text nodes (safe).
// ---------------------------------------------------------------------------

const $ = (id) => document.getElementById(id);

function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k === "value") e.value = v;
    else if (k === "disabled") e.disabled = true;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const c of children)
    if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}

// UI-only state (not part of the session)
const ui = {
  busy: null, // label of the running step, or null
  busySince: 0, // when the current step started (for the seconds counter)
  editingId: null, // attribute being edited inline
  editDraft: "",
  editError: "",
  logOpen: false,
  openLogEntries: new Set(),
  renderedChatCount: 0, // chat items already in the DOM
  msgEls: {}, // message ID -> element
  pathCards: {}, // path ID -> card element
  feedbackBar: null, // "Submit feedback" row under the path cards
  highlightedMsgId: null,
  pendingRetry: null, // {resolve, reject} while an error waits for Retry
};

// ---------------------------------------------------------------------------
// Hooks from workflow.js
// ---------------------------------------------------------------------------

W.setHooks({
  onChange: render,
  onBusy: (label) => {
    if (label !== ui.busy) ui.busySince = Date.now(); // restart the timer for each new step
    ui.busy = label;
    render();
  },
  // API/prompt error: show it with a Retry button; the workflow waits here.
  waitForRetry: (message) =>
    new Promise((resolve, reject) => {
      ui.pendingRetry = { resolve, reject };
      showError(message, true);
    }),
  onError: (message) => showError(message, false),
});

function showError(message, withRetry) {
  $("error-message").textContent = message;
  $("error-retry").hidden = !withRetry;
  $("error-dismiss").hidden = withRetry;
  $("error-box").hidden = false;
}

$("error-retry").addEventListener("click", () => {
  $("error-box").hidden = true;
  const p = ui.pendingRetry;
  ui.pendingRetry = null;
  if (p) p.resolve();
});
$("error-dismiss").addEventListener("click", () => {
  $("error-box").hidden = true;
});

// ---------------------------------------------------------------------------
// Start screen (Workflow 0)
// ---------------------------------------------------------------------------

if (CONFIG.SHOW_DEBUG_TOOLS) $("log-toggle").hidden = false;
// "Download log" (header and summary screen) only with debug tools on
if (!CONFIG.SHOW_DEBUG_TOOLS) {
  $("download-log").hidden = true;
  $("summary-download").hidden = true;
}
// Local models (Ollama) need no API key
if (!needsApiKey()) $("api-key-row").hidden = true;

$("start-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const key = $("api-key").value.trim();
  if (needsApiKey()) {
    if (!key) {
      $("start-error").textContent = "Please paste your Gemini API key.";
      return;
    }
    setApiKey(key);
  }
  $("start-button").disabled = true;
  const err = await W.startSession($("degree").value);
  $("start-button").disabled = false;
  $("start-error").textContent = err || "";
  if (!err) $("message-input").focus();
});

// ---------------------------------------------------------------------------
// Header buttons: Download log, Start over, Show workflow log
// ---------------------------------------------------------------------------

function downloadLog() {
  const data = W.exportSession();
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: "application/json",
  });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const a = el("a", {
    href: URL.createObjectURL(blob),
    download: `session_${stamp}.json`,
  });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function startOver() {
  if (
    !confirm(
      CONFIG.SHOW_DEBUG_TOOLS
        ? "Start over? This clears the conversation and the log. Download the log first if you need it."
        : "Start over? This clears the conversation.",
    )
  )
    return;
  if (ui.pendingRetry) {
    ui.pendingRetry.reject(new W.SessionEnded());
    ui.pendingRetry = null;
  }
  W.startOver(); // clears state and log; the API key stays in memory
  Object.assign(ui, {
    busy: null,
    editingId: null,
    editDraft: "",
    editError: "",
    renderedChatCount: 0,
    msgEls: {},
    pathCards: {},
    feedbackBar: null,
    highlightedMsgId: null,
  });
  ui.openLogEntries.clear();
  $("chat").replaceChildren();
  $("debug-output").replaceChildren();
  $("error-box").hidden = true;
  $("message-input").value = "";
  $("compose-error").textContent = "";
  $("copy-status").textContent = "";
  render();
}

$("download-log").addEventListener("click", downloadLog);
$("summary-download").addEventListener("click", downloadLog);
$("start-over").addEventListener("click", startOver);
$("summary-start-over").addEventListener("click", startOver);

function setLogOpen(open) {
  ui.logOpen = open;
  $("log-panel").hidden = !open;
  $("log-toggle").setAttribute("aria-pressed", String(open));
  $("log-toggle").textContent = open
    ? "Hide workflow log"
    : "Show workflow log";
  if (open) renderLog();
}
$("log-toggle").addEventListener("click", () => setLogOpen(!ui.logOpen));
$("log-close").addEventListener("click", () => setLogOpen(false));

// ---------------------------------------------------------------------------
// Chat input (Workflow 1 starts here)
// ---------------------------------------------------------------------------

function send() {
  if (ui.busy || W.state.phase !== "profiling") return;
  const input = $("message-input");
  const err = W.sendStudentMessage(input.value);
  $("compose-error").textContent = err || "";
  if (!err) input.value = "";
  renderControls();
}

$("compose").addEventListener("submit", (e) => {
  e.preventDefault();
  send();
});
$("message-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    send();
  }
});
$("message-input").addEventListener("input", renderControls);
$("end-session").addEventListener("click", () => W.endSession());

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const PHASES = ["profiling", "paths_shown", "summary"];

function render() {
  const phase = W.state.phase;
  const started = phase !== "not_started";
  $("start-screen").hidden = started;
  $("app-header").hidden = !started;
  $("session-screen").hidden = !(
    phase === "profiling" || phase === "paths_shown"
  );
  $("summary-screen").hidden = phase !== "summary";

  if (started) {
    renderProgress(phase);
    if (phase === "summary") {
      renderSummary();
      renderProfile($("summary-profile-panel"), false);
    } else {
      renderChat();
      renderProfile($("profile-panel"), true);
    }
  }
  renderControls();
  if (ui.logOpen) renderLog();
}

function renderProgress(phase) {
  const current = PHASES.indexOf(phase);
  document.querySelectorAll(".progress li").forEach((li) => {
    const i = PHASES.indexOf(li.dataset.phase);
    li.className = i === current ? "current" : i < current ? "done" : "";
    if (i === current) li.setAttribute("aria-current", "step");
    else li.removeAttribute("aria-current");
  });
}

function renderControls() {
  const phase = W.state.phase;
  // The chat closes once the career paths are shown: from then on the
  // student reacts to the paths, then submits feedback or ends the session.
  const chatOpen = phase === "profiling";
  const input = $("message-input");
  input.disabled = !chatOpen;
  input.placeholder = chatOpen
    ? "Type your answer… (Enter to send, Shift+Enter for a new line)"
    : "The chat is closed. React to each path above, then submit your feedback.";
  $("busy").hidden = !ui.busy;
  $("busy-label").textContent = ui.busy
    ? `${ui.busy} ${Math.floor((Date.now() - ui.busySince) / 1000)}s`
    : "";
  $("send-button").disabled = !!ui.busy || !chatOpen;
  $("end-session").disabled = !!ui.busy || phase !== "paths_shown";
  updateFeedbackBar();
  $("debug-rerun").disabled = !!ui.busy || phase === "not_started";
  const len = $("message-input").value.length;
  $("char-count").textContent = `${len}/${CONFIG.MAX_MESSAGE_CHARS}`;
  $("char-count").className =
    len > CONFIG.MAX_MESSAGE_CHARS ? "error-text" : "muted";
}

// ---- Chat ----

function renderChat() {
  const items = W.state.messages;
  const chat = $("chat");
  const hadNew = ui.renderedChatCount < items.length;
  for (let i = ui.renderedChatCount; i < items.length; i++)
    chat.append(chatItemEl(items[i]));
  ui.renderedChatCount = items.length;

  // Update things that can change after an item is first drawn
  for (const m of items) {
    if (CONFIG.SHOW_DEBUG_TOOLS && m.kind === "student" && m.label) {
      const meta = ui.msgEls[m.id]?.querySelector(".msg-meta");
      if (meta && !meta.querySelector(".label-tag"))
        meta.append(el("span", { class: "label-tag", text: m.label }));
    }
  }
  for (const [id, card] of Object.entries(ui.pathCards))
    updatePathCard(
      card,
      W.state.paths.find((p) => p.id === id),
    );
  updateFeedbackBar();
  if (hadNew) chat.scrollTop = chat.scrollHeight;
}

function chatItemEl(item) {
  if (item.kind === "note")
    return el("div", { class: "note", text: item.text });
  if (item.kind === "paths") return pathsEl(item);
  const who = item.kind === "mentor" ? "Mentor" : "You";
  const e = el(
    "div",
    { class: `msg msg-${item.kind}`, "data-id": item.id },
    el(
      "div",
      { class: "msg-meta" },
      el("span", { text: `${who} · ${item.id}` }),
    ),
    el("p", { class: "msg-body", text: item.text }),
  );
  ui.msgEls[item.id] = e;
  return e;
}

// ---- Path cards (HUMAN CHECKPOINT - reactions) ----

const REACTIONS = [
  ["interested", "Interested"],
  ["unsure", "Unsure"],
  ["not_for_me", "Not for me"],
];

function pathsEl(item) {
  const wrap = el("div", { class: "paths" });
  for (const id of item.pathIds) {
    const path = W.state.paths.find((p) => p.id === id);
    const reason = el("textarea", {
      class: "reaction-reason",
      rows: "2",
      placeholder: "Why? (optional)",
      "aria-label": `Reason for your reaction to ${path.title}`,
      onchange: (e) =>
        W.setReaction(
          id,
          W.state.reactions[id]?.reaction ?? null,
          e.target.value,
        ),
    });
    const buttons = REACTIONS.map(([value, label]) =>
      el("button", {
        type: "button",
        class: "secondary",
        "data-reaction": value,
        "aria-pressed": "false",
        text: label,
        onclick: () => W.setReaction(id, value, reason.value),
      }),
    );
    const card = el(
      "div",
      { class: "path-card", "data-path": id },
      el("h3", { text: path.title }),
      el("p", { text: path.description }),
      el("div", { class: "chips" }),
      el(
        "div",
        { class: "reactions", role: "group", "aria-label": "Your reaction" },
        ...buttons,
      ),
      reason,
    );
    ui.pathCards[id] = card;
    updatePathCard(card, path);
    wrap.append(card);
  }

  // Submitting the feedback generates the session summary (Workflow 4).
  ui.feedbackBar = el(
    "div",
    { class: "feedback-bar" },
    el("button", {
      type: "button",
      class: "feedback-submit",
      text: "Submit feedback and see summary",
      onclick: submitFeedback,
    }),
    el("span", { class: "feedback-hint muted small" }),
  );
  wrap.append(ui.feedbackBar);
  updateFeedbackBar();
  return wrap;
}

/** Enable "Submit feedback" once every path has a reaction; show how many are left. */
function updateFeedbackBar() {
  const bar = ui.feedbackBar;
  if (!bar) return;
  const total = W.state.paths.length;
  const missing = W.pathsMissingReaction(
    W.state.paths,
    W.state.reactions,
  ).length;
  const open = W.state.phase === "paths_shown";
  bar.querySelector(".feedback-submit").disabled =
    !open || !!ui.busy || missing > 0;
  bar.querySelector(".feedback-hint").textContent = !open
    ? ""
    : missing > 0
      ? `React to every path to continue (${total - missing} of ${total} done).`
      : "Your reactions will be used to write your summary.";
}

function submitFeedback() {
  if (ui.busy) return;
  // Save any reason text that hasn't been committed yet (its change event may not have fired).
  for (const [id, card] of Object.entries(ui.pathCards)) {
    const r = W.state.reactions[id];
    if (r)
      W.setReaction(
        id,
        r.reaction,
        card.querySelector(".reaction-reason").value,
      );
  }
  const err = W.submitPathFeedback();
  if (err) $("compose-error").textContent = err;
}

function updatePathCard(card, path) {
  if (!path) return;
  card
    .querySelector(".chips")
    .replaceChildren(...chipEls(path, $("profile-panel")));
  const current = W.state.reactions[path.id]?.reaction;
  const open = W.state.phase === "paths_shown";
  card.querySelectorAll(".reactions button").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.reaction === current));
    b.disabled = !open;
  });
  card.querySelector(".reaction-reason").disabled = !open;
}

/** Cited-attribute chips: click to highlight the attribute in the given profile panel. */
function chipEls(path, panel) {
  return path.cited_attribute_ids.map((aid) => {
    const attr = W.state.profile.find((a) => a.id === aid);
    return el("button", {
      type: "button",
      class: "chip" + (attr && attr.status === "rejected" ? " rejected" : ""),
      text: attr ? `${aid}: ${attr.text}` : aid,
      title:
        attr && attr.status === "rejected"
          ? "You have rejected this point since"
          : "Show in profile",
      onclick: () => highlightAttribute(panel, aid),
    });
  });
}

function highlightAttribute(panel, id) {
  const li = panel.querySelector(`[data-id="${CSS.escape(id)}"]`);
  if (!li) return;
  li.scrollIntoView({ block: "nearest", behavior: "smooth" });
  flash(li);
}

function flash(node) {
  node.classList.remove("flash");
  void node.offsetWidth; // restart the effect
  node.classList.add("flash");
  setTimeout(() => node.classList.remove("flash"), 1800);
}

/** "from M4": scroll to the source message and highlight the quoted text. */
function showSource(attr) {
  const msg = W.state.messages.find((m) => m.id === attr.source_message_id);
  const msgEl = ui.msgEls[attr.source_message_id];
  if (!msg || !msgEl) return;

  // remove the previous highlight
  if (ui.highlightedMsgId && ui.msgEls[ui.highlightedMsgId]) {
    const prev = W.state.messages.find((m) => m.id === ui.highlightedMsgId);
    ui.msgEls[ui.highlightedMsgId].querySelector(".msg-body").textContent =
      prev.text;
  }
  const body = msgEl.querySelector(".msg-body");
  const range = findQuoteRange(msg.text, attr.source_text);
  if (range) {
    body.replaceChildren(
      msg.text.slice(0, range.start),
      el("mark", { text: msg.text.slice(range.start, range.end) }),
      msg.text.slice(range.end),
    );
  }
  ui.highlightedMsgId = msg.id;
  msgEl.scrollIntoView({ block: "center", behavior: "smooth" });
  flash(msgEl);
}

// ---- Profile panel (HUMAN CHECKPOINT - edit / reject / restore) ----

function renderProfile(container, inSession) {
  const editorFocused =
    document.activeElement?.classList.contains("attr-editor");
  const active = W.state.profile.filter((a) => a.status === "active");
  const rejected = W.state.profile.filter((a) => a.status === "rejected");
  const list = (attrs, emptyText) =>
    attrs.length
      ? el(
          "ul",
          { class: "attr-list" },
          ...attrs.map((a) => attributeEl(a, inSession)),
        )
      : el("p", { class: "empty", text: emptyText });

  container.replaceChildren(
    el("h3", { text: `Active (${active.length})` }),
    list(active, "Nothing yet. Points appear here as you answer."),
    el("h3", { text: `Rejected (${rejected.length})` }),
    list(rejected, "None."),
  );

  if (editorFocused) container.querySelector(".attr-editor")?.focus();
}

function attributeEl(a, inSession) {
  const disabled = !!ui.busy;
  const li = el("li", { class: `attr ${a.status}`, "data-id": a.id });

  if (ui.editingId === a.id) {
    // Inline editor
    const ta = el("textarea", {
      class: "attr-editor",
      rows: "2",
      value: ui.editDraft,
      "aria-label": `Edit ${a.id}`,
      oninput: (e) => {
        ui.editDraft = e.target.value;
      },
    });
    li.append(
      el("span", { class: "attr-id", text: a.id }),
      ta,
      el("p", { class: "error-text small", text: ui.editError }),
      el(
        "div",
        { class: "attr-actions" },
        el("button", {
          type: "button",
          text: "Save",
          disabled,
          onclick: () => {
            const err = W.editAttribute(a.id, ui.editDraft);
            if (err) {
              ui.editError = err;
              render();
              return;
            }
            ui.editingId = null;
            ui.editError = "";
            render();
          },
        }),
        el("button", {
          type: "button",
          class: "secondary",
          text: "Cancel",
          onclick: () => {
            ui.editingId = null;
            ui.editError = "";
            render();
          },
        }),
      ),
    );
    return li;
  }

  const meta = el("div", { class: "attr-meta" });
  if (a.edited_by_student) meta.append(el("span", { text: "edited by you" }));
  if (inSession) {
    meta.append(
      el("button", {
        type: "button",
        class: "link",
        text: `from ${a.source_message_id}`,
        title: `"${a.source_text}"`,
        onclick: () => showSource(a),
      }),
    );
  } else {
    meta.append(
      el("span", { text: `from ${a.source_message_id}: "${a.source_text}"` }),
    );
  }
  if (a.status === "rejected") {
    meta.append(
      el("span", {
        text:
          a.rejected_by === "student"
            ? "rejected by you"
            : "removed after your correction",
      }),
    );
  }

  const actions = el("div", { class: "attr-actions" });
  if (a.status === "active") {
    actions.append(
      el("button", {
        type: "button",
        class: "secondary",
        text: "Edit",
        disabled,
        onclick: () => {
          ui.editingId = a.id;
          ui.editDraft = a.text;
          ui.editError = "";
          render();
          document.querySelector(".attr-editor")?.focus();
        },
      }),
      el("button", {
        type: "button",
        class: "secondary",
        text: "Reject",
        disabled,
        onclick: () => W.setAttributeStatus(a.id, "rejected"),
      }),
    );
  } else {
    actions.append(
      el("button", {
        type: "button",
        class: "secondary",
        text: "Restore",
        disabled,
        onclick: () => W.setAttributeStatus(a.id, "active"),
      }),
    );
  }

  li.append(
    el(
      "div",
      {},
      el("span", { class: "attr-id", text: a.id }),
      el("span", { text: a.text }),
    ),
    meta,
    actions,
  );
  return li;
}

// ---- Summary screen (Workflow 4 result) ----

function renderSummary() {
  const s = W.state;
  const summary = s.summary || { summary: "", advisor_questions: [] };
  $("summary-text").textContent = summary.summary;

  const qs = summary.advisor_questions;
  $("advisor-questions").replaceChildren(
    ...qs.map((q) => el("li", { text: q })),
  );
  $("advisor-section").hidden = qs.length === 0;

  const panel = $("summary-profile-panel");
  $("summary-paths").replaceChildren(
    ...s.paths.map((p) => {
      const r = s.reactions[p.id];
      const label = r?.reaction
        ? REACTIONS.find(([v]) => v === r.reaction)[1]
        : "No reaction";
      return el(
        "div",
        { class: "summary-path" },
        el("h3", { text: `${p.id} · ${p.title}` }),
        el("p", { text: p.description }),
        el("div", { class: "chips" }, ...chipEls(p, panel)),
        el("p", {
          class: "small",
          text: `Your reaction: ${label}${r?.reason ? ` — "${r.reason}"` : ""}`,
        }),
      );
    }),
  );
}

$("copy-questions").addEventListener("click", async () => {
  const text = (W.state.summary?.advisor_questions || [])
    .map((q, i) => `${i + 1}. ${q}`)
    .join("\n");
  try {
    await navigator.clipboard.writeText(text);
    $("copy-status").textContent = "Copied.";
  } catch {
    // Fallback for browsers that block the clipboard API
    const ta = el("textarea", { value: text });
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    $("copy-status").textContent = ok
      ? "Copied."
      : "Copy failed: select the questions and copy them by hand.";
  }
});

// ---------------------------------------------------------------------------
// Workflow log + debug tool (SHOW_DEBUG_TOOLS)
// ---------------------------------------------------------------------------

$("debug-rerun").addEventListener("click", () => {
  $("debug-output").textContent = "Running…";
  W.debugRerunPaths((result) => {
    const lines = [
      `Result (log panel only; not added to the chat or to state.paths). Attempts: ${result.attempts}`,
    ];
    if (!result.paths.length) lines.push("No valid paths.");
    result.paths.forEach((p, i) =>
      lines.push(
        `${i + 1}. ${p.title} (cites ${p.cited_attribute_ids.join(", ")})\n   ${p.description}`,
      ),
    );
    if (result.dropped.length)
      lines.push("Dropped:", ...result.dropped.map((d) => "  - " + d));
    $("debug-output").textContent = lines.join("\n");
  });
});

function renderLog() {
  const entries = W.state.log;
  const nodes = [];
  for (let i = entries.length - 1; i >= 0; i--)
    nodes.push(logEntryEl(entries[i], i)); // newest first
  $("log-entries").replaceChildren(
    ...(nodes.length
      ? nodes
      : [el("p", { class: "empty", text: "No entries yet." })]),
  );
}

/** Ollama timing in brief, e.g. " (load 21.0s, prompt 850 tok in 1.2s, output 24 tok at 31 tok/s)". */
function timingText(t) {
  if (!t) return "";
  const sec = (ms) => `${(ms / 1000).toFixed(1)}s`;
  const parts = [];
  if (t.load_ms > 500) parts.push(`load ${sec(t.load_ms)}`);
  if (t.prompt_tokens !== null)
    parts.push(`prompt ${t.prompt_tokens} tok in ${sec(t.prompt_ms ?? 0)}`);
  if (t.output_tokens !== null)
    parts.push(
      `output ${t.output_tokens} tok at ${t.output_tokens_per_s ?? "?"} tok/s`,
    );
  if (t.thinking_chars) parts.push(`thinking ${t.thinking_chars} chars`);
  return parts.length ? ` (${parts.join(", ")})` : "";
}

function logEntryEl(e, i) {
  const isLlm = e.type === "llm_call";
  const d = el("details", { class: "log-entry" + (isLlm ? " llm" : "") });
  d.open = ui.openLogEntries.has(i);
  d.addEventListener("toggle", () => {
    if (d.open) ui.openLogEntries.add(i);
    else ui.openLogEntries.delete(i);
  });

  const pre = (title, value) => [
    el("h4", { text: title }),
    el("pre", {
      text: typeof value === "string" ? value : JSON.stringify(value, null, 2),
    }),
  ];

  if (isLlm) {
    const bad = e.validation && !e.validation.ok;
    d.append(
      el(
        "summary",
        { class: bad ? "log-bad" : "" },
        el("span", { class: "kind", text: `#${i + 1}` }),
        `W${e.workflow} · ${e.step} · ${e.prompt_files.join(" + ")} · attempt ${e.attempt}` +
          `${e.json_retry ? " · JSON retry" : ""} · ${e.duration_ms} ms${timingText(e.timing)} → ${e.decision ?? ""}`,
      ),
    );
    if (e.validation) d.append(...pre("Validation", e.validation));
    if (e.filled_system !== null)
      d.append(...pre("System prompt (system.md, filled)", e.filled_system));
    d.append(
      ...pre("Filled prompt", e.filled_prompt),
      ...pre("Raw response", e.raw_response),
    );
    if (e.parsed !== null) d.append(...pre("Parsed", e.parsed));
    d.append(
      ...pre("Details", {
        provider: e.provider,
        model: e.model,
        finish_reason: e.finish_reason,
        timing: e.timing,
        timestamp: e.timestamp,
        phase: e.phase,
        unused_placeholders: e.unused_placeholders,
      }),
    );
  } else {
    const brief =
      e.step || e.id || e.label || e.to || e.path_id || e.message || "";
    const bad = ["error", "fallback", "forced_decision"].includes(e.type);
    d.append(
      el(
        "summary",
        { class: bad ? "log-bad" : "" },
        el("span", { class: "kind", text: `#${i + 1}` }),
        `${e.type}${brief ? " · " + brief : ""}`,
      ),
    );
    d.append(...pre("Entry", e));
  }
  return d;
}

render();

// Tick the seconds counter on the loading indicator once a second.
setInterval(() => {
  if (ui.busy) renderControls();
}, 1000);
