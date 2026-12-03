// workflow.js - session state, phases and Workflows 0-4. No DOM code here:
// app.js registers hooks (onChange, onBusy, waitForRetry, onError) and renders.
//
// Phases: "profiling" -> "paths_shown" -> "summary"
// Workflow numbers match the design document and appear in the log.

import { CONFIG } from "./config.js";
import * as V from "./validators.js";
import { buildPrompt, loadVerbatim, PromptError } from "./prompts.js";
import { callLLM, LlmError, modelLabel, warmUp } from "./llm.js";

// ---------------------------------------------------------------------------
// State: one plain object. Nothing is stored outside the browser tab.
// ---------------------------------------------------------------------------

function newState(degree = "") {
  return {
    phase: "not_started",
    degree,
    messages: [], // chat items: {kind: "student"|"mentor", id: "M3", text, label?} or {kind: "note"|"paths", ...}
    profile: [], // attributes, see addAttribute()
    paths: [], // {id: "P1", title, description, cited_attribute_ids}
    reactions: {}, // pathId -> {reaction: "interested"|"unsure"|"not_for_me"|null, reason}
    mentorQuestionCount: 0,
    summary: null, // {summary, advisor_questions}
    log: [],
    counters: { message: 0, attribute: 0, path: 0 },
  };
}

export let state = newState();

// Thrown when "Start over" happens while a workflow is still running.
export class SessionEnded extends Error {
  constructor() {
    super("Session ended");
    this.name = "SessionEnded";
  }
}

// Hooks set by app.js
let hooks = {
  onChange: () => {}, // state changed: re-render
  onBusy: () => {}, // label string, or null when idle
  waitForRetry: () => Promise.reject(new SessionEnded()), // show error + Retry; resolves on click
  onError: () => {}, // unexpected error with no retry
};
export function setHooks(h) {
  hooks = { ...hooks, ...h };
}

const notify = () => hooks.onChange(state);

// Only one workflow runs at a time. activeRun is a token for the current run.
let activeRun = null;
export const isRunning = () => activeRun !== null;

function ensureAlive(s) {
  if (s !== state) throw new SessionEnded();
}

// ---------------------------------------------------------------------------
// Logging
// ---------------------------------------------------------------------------

function log(type, data = {}) {
  const entry = {
    type,
    timestamp: new Date().toISOString(),
    phase: state.phase,
    ...data,
  };
  state.log.push(entry);
  notify();
  return entry;
}

function setPhase(phase) {
  const from = state.phase;
  state.phase = phase;
  log("phase_change", { from, to: phase });
}

// ---------------------------------------------------------------------------
// Chat messages
// ---------------------------------------------------------------------------

/** Student and mentor messages get IDs M1, M2, ... */
function addMessage(kind, text, extra = {}) {
  const msg = { kind, id: `M${++state.counters.message}`, text, ...extra };
  state.messages.push(msg);
  notify();
  return msg;
}

/** Notes and path cards appear in the chat but are not messages (no ID, not in history). */
function addChatItem(item) {
  state.messages.push(item);
  notify();
}

// ---------------------------------------------------------------------------
// Formatting data for the {placeholders} (plain text, see the spec)
// ---------------------------------------------------------------------------

const isChatMessage = (m) => m.kind === "student" || m.kind === "mentor";

/** "Mentor: ..." / "Student: ..." lines. If `before` is given, only messages before it. */
export function formatHistory(messages, before = null) {
  const lines = [];
  for (const m of messages) {
    if (m === before) break;
    if (isChatMessage(m))
      lines.push(`${m.kind === "mentor" ? "Mentor" : "Student"}: ${m.text}`);
  }
  return lines.join("\n");
}

export function formatAttribute(a) {
  return `[${a.id}] ${a.text} (source: "${a.source_text}"${a.edited_by_student ? "; edited by student" : ""})`;
}

export function formatProfile(profile, status = "active") {
  return profile
    .filter((a) => a.status === status)
    .map(formatAttribute)
    .join("\n");
}

export function formatPaths(paths) {
  return paths
    .map(
      (p) =>
        `[${p.id}] ${p.title} - ${p.description} (cites ${p.cited_attribute_ids.join(", ")})`,
    )
    .join("\n");
}

export const REACTION_LABELS = {
  interested: "interested",
  unsure: "unsure",
  not_for_me: "not for me",
};

export function formatReactions(paths, reactions) {
  return paths
    .map((p) => {
      const r = reactions[p.id] || {};
      const label = r.reaction ? REACTION_LABELS[r.reaction] : "no reaction";
      return `[${p.id}] ${p.title} - ${label}${r.reason ? ` - "${r.reason}"` : ""}`;
    })
    .join("\n");
}

const activeAttributes = () =>
  state.profile.filter((a) => a.status === "active");

// ---------------------------------------------------------------------------
// Running a workflow: one at a time, with a busy label and error handling
// ---------------------------------------------------------------------------

async function run(fn) {
  if (activeRun) return;
  const token = {};
  activeRun = token;
  try {
    return await fn();
  } catch (err) {
    if (err instanceof SessionEnded) return;
    log("error", { message: err.message, stack: String(err.stack || "") });
    hooks.onError(err.message);
  } finally {
    if (activeRun === token) {
      activeRun = null;
      hooks.onBusy(null);
      notify();
    }
  }
}

const setBusy = (label) => hooks.onBusy(label);

/**
 * Runs fn(). On an API or prompt-file error: log it, show the error with a
 * Retry button, and when the student clicks Retry, run the same step again.
 * The student's message is already in state, so nothing is lost.
 */
async function withManualRetry(fn, s, stepName) {
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof SessionEnded) throw err;
      ensureAlive(s);
      const isPrompt = err instanceof PromptError;
      log("error", {
        step: stepName,
        kind: isPrompt
          ? "prompt_file"
          : err instanceof LlmError
            ? "api"
            : "other",
        message: err.message,
        status: err.status ?? null,
        file: err.file ?? null,
        placeholder: err.placeholder ?? null,
      });
      await hooks.waitForRetry(err.message);
      ensureAlive(s);
      log("manual_retry", { step: stepName });
    }
  }
}

/**
 * One LLM call: load + fill the prompt file(s), call the model, log it.
 * Returns the log entry (the workflow adds parsed result / validation to it).
 */
async function callOnce({
  workflow,
  step,
  file,
  vars,
  useSystem,
  attempt = 1,
  jsonRetry = false,
  json = false,
}) {
  const s = state;
  const entry = await withManualRetry(
    async () => {
      const prompt = await buildPrompt(file, vars);
      const system = useSystem
        ? await buildPrompt("system.md", { degree: s.degree })
        : null;
      const t0 = performance.now();
      const res = await callLLM({
        system: system ? system.text : null,
        user: prompt.text,
        json,
      });
      return {
        type: "llm_call",
        workflow,
        step,
        prompt_files: useSystem ? ["system.md", file] : [file],
        filled_system: system ? system.text : null,
        filled_prompt: prompt.text,
        unused_placeholders: prompt.unused,
        raw_response: res.text,
        parsed: null,
        decision: null,
        validation: null,
        attempt,
        json_retry: jsonRetry,
        provider: CONFIG.PROVIDER,
        model: res.model,
        finish_reason: res.finishReason,
        timing: res.timing ?? null, // Ollama only: load / prompt / output breakdown
        timestamp: new Date().toISOString(),
        duration_ms: Math.round(performance.now() - t0),
      };
    },
    s,
    step,
  );
  ensureAlive(s);
  entry.phase = state.phase;
  state.log.push(entry);
  notify();
  return entry;
}

/** A call that expects text (mentor replies). */
async function callText(opts) {
  const entry = await callOnce(opts);
  entry.decision = "text reply";
  return entry.raw_response.trim();
}

/**
 * A call that expects JSON: strip fences, parse, check the shape.
 * If that fails, retry the same call once (json_retry).
 * Returns {ok: true, value, entry} or {ok: false, error, entry}.
 */
async function callJson(opts, shapeCheck) {
  const attemptParse = (entry) => {
    const p = V.parseJsonResponse(entry.raw_response);
    const checked = p.ok ? shapeCheck(p.value) : p;
    entry.parsed = checked.ok ? checked.value : null;
    if (!checked.ok) entry.decision = `malformed: ${checked.error}`;
    return checked;
  };

  let entry = await callOnce({ ...opts, json: true, jsonRetry: false });
  let result = attemptParse(entry);
  if (!result.ok) {
    entry = await callOnce({ ...opts, json: true, jsonRetry: true });
    result = attemptParse(entry);
  }
  return result.ok
    ? { ok: true, value: result.value, entry }
    : { ok: false, error: result.error, entry };
}

// ===========================================================================
// WORKFLOW 0 - START
// ===========================================================================

/** Returns an error string for the start screen, or null on success. */
export async function startSession(degreeInput) {
  const degree = degreeInput.trim();
  const err = V.validateDegree(degree, CONFIG.MAX_DEGREE_CHARS);
  if (err) return err;

  // Opening message: shown verbatim, no LLM call.
  let opening;
  try {
    opening = await loadVerbatim("opening_message.md");
  } catch (e) {
    return e.message;
  }
  state = newState(degree);
  log("session_start", { degree, model: modelLabel() });
  setPhase("profiling");
  addMessage("mentor", opening, { source_step: "0 opening_message" });

  // Load the local model in the background while the student reads the opening message.
  const s = state;
  warmUp().then((r) => {
    if (s === state && !r.skipped) log("model_warmup", r);
  });
  return null;
}

/** "Start over": clear state and log. The API key stays in llm.js memory. */
export function startOver() {
  activeRun = null;
  state = newState();
  notify();
}

// ===========================================================================
// WORKFLOW 1 - STUDENT SENDS A CHAT MESSAGE
// ===========================================================================

/** Returns an error string if the message is invalid, otherwise runs the workflow. */
export function sendStudentMessage(text) {
  const err = V.validateMessage(text, CONFIG.MAX_MESSAGE_CHARS);
  if (err) return err;
  if (state.phase !== "profiling" && state.phase !== "paths_shown")
    return "The chat is closed.";
  if (isRunning()) return "Please wait for the current step to finish.";

  run(async () => {
    const msg = addMessage("student", text);
    const msgLog = log("student_message", { id: msg.id, text, label: null });

    // WORKFLOW 1 - ROUTING: classify the message
    setBusy("Reading your message...");
    const label = await classify(msg);
    msg.label = label;
    msgLog.label = label;
    notify();

    if (label === "question") {
      // "question" route: answer it as the mentor
      setBusy("Answering your question...");
      const reply = await callText({
        workflow: 1,
        step: "1 answer_question",
        file: "answer_question.md",
        useSystem: true,
        vars: {
          student_message: msg.text,
          history: formatHistory(state.messages, msg),
          profile: formatProfile(state.profile),
          degree: state.degree,
        },
      });
      addMessage("mentor", reply, { source_step: "1 answer_question" });
    } else {
      // "answer" or "correction": WORKFLOW 2
      await extractAndUpdateProfile(msg, label);
    }

    // WORKFLOW 3 only while profiling
    if (state.phase === "profiling") await workflow3();
  });
  return null;
}

/** Workflow 1: returns "answer" | "correction" | "question". */
async function classify(msg) {
  const r = await callJson(
    {
      workflow: 1,
      step: "1 classify",
      file: "classify_message.md",
      useSystem: false,
      vars: {
        student_message: msg.text,
        history: formatHistory(state.messages, msg),
        profile: formatProfile(state.profile),
      },
    },
    V.checkClassification,
  );

  if (r.ok) {
    r.entry.decision = `label: ${r.value.label}`;
    return r.value.label;
  }
  // Fallback: still malformed after the JSON retry -> treat as "answer"
  log("fallback", {
    workflow: 1,
    step: "1 classify",
    reason: r.error,
    used: "answer",
  });
  return "answer";
}

// ===========================================================================
// WORKFLOW 2 - PROMPT CHAINING: extract -> check in code -> update profile
// ===========================================================================

async function extractAndUpdateProfile(msg, label) {
  setBusy("Updating your profile...");
  let feedback = ""; // {validation_feedback}: empty on the first attempt

  for (let attempt = 1; attempt <= CONFIG.MAX_EXTRACT_ATTEMPTS; attempt++) {
    // 2a. EXTRACT
    const r = await callJson(
      {
        workflow: 2,
        step: "2a extract",
        file: "extract_attributes.md",
        useSystem: false,
        attempt,
        vars: {
          student_message: msg.text,
          message_label: label,
          history: formatHistory(state.messages, msg),
          profile: formatProfile(state.profile, "active"),
          rejected_attributes: formatProfile(state.profile, "rejected"),
          validation_feedback: feedback,
        },
      },
      V.checkExtractionShape,
    );

    // 2b. CHECK IN CODE
    let passed = [];
    let failures;
    if (!r.ok) {
      failures = [r.error]; // e.g. "response was not valid JSON"
    } else {
      ({ passed, failures } = V.validateExtraction(
        r.value.attributes,
        msg.text,
        state.profile,
        CONFIG,
      ));
    }
    r.entry.validation = {
      ok: failures.length === 0,
      passed_items: passed.length,
      failures,
    };
    r.entry.decision = failures.length
      ? `${failures.length} failure(s)`
      : `valid (${passed.length} item(s))`;
    notify();

    if (failures.length === 0) {
      applyExtraction(
        passed.map((p) => p.item),
        msg,
      ); // 2d
      return;
    }
    if (attempt === CONFIG.MAX_EXTRACT_ATTEMPTS) {
      // Last attempt: apply only the items that passed, drop the rest.
      log("fallback", {
        workflow: 2,
        step: "2c retry limit reached",
        applied_items: passed.length,
        dropped: failures,
      });
      applyExtraction(
        passed.map((p) => p.item),
        msg,
      ); // 2d
      return;
    }
    // 2c. REGENERATE with the failures as plain factual lines
    feedback = failures.join("\n");
  }
}

/** 2d. UPDATE PROFILE (code only). */
function applyExtraction(items, msg) {
  const changes = { added: [], updated: [], removed: [] };

  for (const item of items) {
    if (item.action === "add") {
      // Code assigns the ID; any ID from the model is ignored.
      const attr = {
        id: `A${++state.counters.attribute}`,
        text: item.attribute.trim(),
        source_text: item.source_text,
        source_message_id: msg.id,
        edited_by_student: false,
        status: "active",
        rejected_by: null,
        history: [],
      };
      state.profile.push(attr);
      changes.added.push(attr.id);
      logProfileChange("model", "add", null, attr);
    } else {
      const attr = V.findAttribute(state.profile, item.id.trim());
      const before = snapshot(attr);
      if (item.action === "update") {
        attr.history.push(versionOf(attr, "model"));
        attr.text = item.attribute.trim();
        attr.source_text = item.source_text;
        attr.source_message_id = msg.id;
        attr.edited_by_student = false; // the current text is now the model's
        changes.updated.push(attr.id);
        logProfileChange("model", "update", before, attr);
      } else {
        attr.status = "rejected";
        attr.rejected_by = "correction";
        changes.removed.push(attr.id);
        logProfileChange("model", "remove", before, attr);
      }
    }
  }

  const parts = [];
  if (changes.added.length) parts.push(`added ${changes.added.join(", ")}`);
  if (changes.updated.length)
    parts.push(`updated ${changes.updated.join(", ")}`);
  if (changes.removed.length)
    parts.push(`removed ${changes.removed.join(", ")}`);
  if (parts.length)
    addChatItem({ kind: "note", text: `Profile updated: ${parts.join("; ")}` });
}

/** Copy of an attribute without its history, for before/after in the log. */
function snapshot(attr) {
  if (!attr) return null;
  const { history, ...rest } = attr;
  return { ...rest };
}

function versionOf(attr, replacedBy) {
  return {
    text: attr.text,
    source_text: attr.source_text,
    source_message_id: attr.source_message_id,
    edited_by_student: attr.edited_by_student,
    replaced_by: replacedBy,
    replaced_at: new Date().toISOString(),
  };
}

function logProfileChange(by, action, before, attr) {
  log("profile_change", {
    by,
    action,
    id: attr.id,
    before,
    after: snapshot(attr),
  });
}

// ===========================================================================
// HUMAN CHECKPOINT - PROFILE PANEL (no LLM; used from the next call onwards)
// ===========================================================================

/** Returns an error string or null. */
export function editAttribute(id, newText) {
  if (isRunning()) return "Please wait for the current step to finish.";
  const err = V.validateAttributeText(newText, CONFIG.MAX_ATTRIBUTE_CHARS);
  if (err)
    return err === "attribute is empty"
      ? "The text can't be empty."
      : `Please keep it under ${CONFIG.MAX_ATTRIBUTE_CHARS} characters.`;
  const attr = V.findAttribute(state.profile, id);
  if (!attr) return "Unknown profile point.";
  if (newText.trim() === attr.text) return null;
  const before = snapshot(attr);
  attr.history.push(versionOf(attr, "student"));
  attr.text = newText.trim();
  attr.edited_by_student = true;
  logProfileChange("student", "edit", before, attr);
  return null;
}

export function setAttributeStatus(id, status) {
  if (isRunning()) return;
  const attr = V.findAttribute(state.profile, id);
  if (!attr || attr.status === status) return;
  const before = snapshot(attr);
  attr.status = status;
  attr.rejected_by = status === "rejected" ? "student" : null;
  logProfileChange(
    "student",
    status === "rejected" ? "reject" : "restore",
    before,
    attr,
  );
}

// ===========================================================================
// WORKFLOW 3 - ROUTING (sufficiency), THEN EVALUATOR-OPTIMIZER (paths)
// ===========================================================================

async function workflow3() {
  // 3a. SUFFICIENCY CHECK
  setBusy("Checking your profile...");
  const activeCount = activeAttributes().length;
  let enough;

  if (activeCount < CONFIG.MIN_ATTRIBUTES_FOR_PATHS) {
    enough = false;
    log("decision", {
      workflow: 3,
      step: "3a sufficiency",
      llm_called: false,
      decision: "not enough",
      reason: `${activeCount} active point(s), minimum is ${CONFIG.MIN_ATTRIBUTES_FOR_PATHS}`,
    });
  } else if (state.mentorQuestionCount >= CONFIG.MAX_MENTOR_QUESTIONS) {
    enough = true;
    log("forced_decision", {
      workflow: 3,
      step: "3a sufficiency",
      llm_called: false,
      decision: "enough",
      reason: `mentor has asked ${state.mentorQuestionCount} questions (max ${CONFIG.MAX_MENTOR_QUESTIONS})`,
    });
  } else {
    const r = await callJson(
      {
        workflow: 3,
        step: "3a sufficiency",
        file: "check_profile_sufficiency.md",
        useSystem: false,
        vars: {
          profile: formatProfile(state.profile),
          history: formatHistory(state.messages),
        },
      },
      V.checkSufficiency,
    );
    if (r.ok) {
      enough = r.value.enough;
      r.entry.decision = enough ? "enough" : "not enough";
    } else {
      enough = false;
      log("fallback", {
        workflow: 3,
        step: "3a sufficiency",
        reason: r.error,
        used: "not enough",
      });
    }
  }

  if (!enough) {
    // 3b. NOT ENOUGH: ask the next question
    setBusy("Thinking of a question...");
    const question = await callText({
      workflow: 3,
      step: "3b next_question",
      file: "next_question.md",
      useSystem: true,
      vars: {
        profile: formatProfile(state.profile, "active"),
        rejected_attributes: formatProfile(state.profile, "rejected"),
        history: formatHistory(state.messages),
        degree: state.degree,
      },
    });
    addMessage("mentor", question, { source_step: "3b next_question" });
    state.mentorQuestionCount++;
    log("mentor_question", { count: state.mentorQuestionCount });
    return;
  }

  // 3c. ENOUGH: suggest paths
  setBusy("Finding career paths...");
  const { paths } = await suggestPaths(false);

  if (paths.length === 0) {
    addChatItem({
      kind: "note",
      text: "Career paths could not be suggested this time. They will be tried again after your next answer.",
    });
    log("fallback", {
      workflow: 3,
      step: "3c suggest_paths",
      reason: "no valid paths remained",
      stays_in: "profiling",
    });
    return;
  }

  // Code assigns path IDs P1, P2, ...
  const shown = paths.map((p) => ({ id: `P${++state.counters.path}`, ...p }));
  state.paths.push(...shown);
  addChatItem({ kind: "paths", pathIds: shown.map((p) => p.id) });
  log("paths_shown", { paths: shown });
  setPhase("paths_shown");
}

/**
 * 3c. Suggest paths + evaluate in code + regenerate with feedback.
 * Does not change state.paths (so the debug re-run can use it too).
 * Returns { paths, dropped, attempts }.
 */
async function suggestPaths(debug) {
  const step = debug ? "3c suggest_paths (debug re-run)" : "3c suggest_paths";
  let feedback = "";
  let lastPaths = null;

  for (let attempt = 1; attempt <= CONFIG.MAX_PATH_ATTEMPTS; attempt++) {
    const r = await callJson(
      {
        workflow: 3,
        step,
        file: "suggest_paths.md",
        useSystem: true,
        attempt,
        // Deliberately no chat history: paths come from profile points only.
        vars: {
          profile: formatProfile(state.profile),
          degree: state.degree,
          validation_feedback: feedback,
        },
      },
      V.checkPathsShape,
    );

    // EVALUATE IN CODE
    let failures;
    if (!r.ok) {
      failures = [r.error];
      lastPaths = null;
    } else {
      lastPaths = r.value.paths;
      ({ failures } = V.validatePaths(lastPaths, state.profile, CONFIG));
    }
    r.entry.validation = { ok: failures.length === 0, failures };
    r.entry.decision = failures.length
      ? `${failures.length} failure(s)`
      : `valid (${lastPaths.length} paths)`;
    notify();

    if (failures.length === 0) {
      const clean = lastPaths.map((p) => ({
        title: p.title.trim(),
        description: String(p.description ?? ""),
        cited_attribute_ids: p.cited_attribute_ids.map(String),
      }));
      return { paths: clean, dropped: [], attempts: attempt };
    }
    feedback = failures.join("\n");
  }

  // After the last attempt: remove invalid citations, drop empty paths.
  const { kept, dropped } = lastPaths
    ? V.salvagePaths(lastPaths, state.profile, CONFIG)
    : { kept: [], dropped: ["last attempt had no usable JSON"] };
  log("fallback", {
    workflow: 3,
    step: `${step}: retry limit reached`,
    kept: kept.length,
    dropped,
  });
  return { paths: kept, dropped, attempts: CONFIG.MAX_PATH_ATTEMPTS };
}

/** Debug tool: re-run 3c on the current profile. Result goes to the log only. */
export function debugRerunPaths(onResult) {
  run(async () => {
    setBusy("Re-running path suggestions (debug)...");
    const result = await suggestPaths(true);
    log("debug_rerun_result", {
      profile_used: formatProfile(state.profile),
      ...result,
    });
    onResult(result);
  });
}

// ===========================================================================
// HUMAN CHECKPOINT - REACTIONS TO PATHS
// ===========================================================================

/** IDs of shown paths that have no reaction yet (empty list = all reacted). */
export function pathsMissingReaction(paths, reactions) {
  return paths.filter((p) => !reactions[p.id]?.reaction).map((p) => p.id);
}

export function setReaction(pathId, reaction, reason) {
  const r = { reaction: reaction ?? null, reason: (reason ?? "").trim() };
  const before = state.reactions[pathId] || null;
  if (before && before.reaction === r.reaction && before.reason === r.reason)
    return;
  state.reactions[pathId] = r;
  log("path_reaction", { path_id: pathId, before, after: r });
}

// ===========================================================================
// WORKFLOW 4 - PROMPT CHAINING (summarise)
// ===========================================================================

/**
 * Submitting feedback on the path cards ends the session: once every shown
 * path has a reaction, Workflow 4 runs. Returns an error string or null.
 */
export function submitPathFeedback() {
  if (state.phase !== "paths_shown")
    return "Career paths are not open for feedback.";
  if (isRunning()) return "Please wait for the current step to finish.";
  const missing = pathsMissingReaction(state.paths, state.reactions);
  if (missing.length)
    return `Please react to every path first (missing: ${missing.join(", ")}).`;
  log("feedback_submitted", { reactions: structuredClone(state.reactions) });
  endSession("feedback_submitted");
  return null;
}

/** trigger: what started Workflow 4 ("end_session_button" or "feedback_submitted"), for the log. */
export function endSession(trigger = "end_session_button") {
  if (state.phase !== "paths_shown") return;
  if (isRunning()) return;
  log("session_end_requested", { trigger });
  run(async () => {
    setBusy("Writing your summary...");
    const r = await callJson(
      {
        workflow: 4,
        step: "4 summarise",
        file: "summarise_session.md",
        useSystem: true,
        vars: {
          profile: formatProfile(state.profile),
          paths: formatPaths(state.paths),
          reactions: formatReactions(state.paths, state.reactions),
          history: formatHistory(state.messages),
          degree: state.degree,
        },
      },
      V.checkSummary,
    );

    if (r.ok) {
      state.summary = r.value;
      r.entry.decision = `summary + ${r.value.advisor_questions.length} questions`;
    } else {
      // Fallback: show the raw text as the summary, no advisor questions
      state.summary = { summary: r.entry.raw_response, advisor_questions: [] };
      log("fallback", {
        workflow: 4,
        step: "4 summarise",
        reason: r.error,
        used: "raw text as summary",
      });
    }
    setPhase("summary");
  });
}

// ---------------------------------------------------------------------------
// Download log
// ---------------------------------------------------------------------------

export function exportSession() {
  return {
    exported_at: new Date().toISOString(),
    config: { ...CONFIG },
    log: state.log,
    final_state: {
      phase: state.phase,
      degree: state.degree,
      messages: state.messages,
      profile: state.profile,
      paths: state.paths,
      reactions: state.reactions,
      mentor_question_count: state.mentorQuestionCount,
      summary: state.summary,
    },
  };
}
