// validators.js - pure functions, no DOM, no state, no LLM.
// Used by workflow.js (checks in Workflows 1-4) and by tests.html.
// Every failure message is a plain factual line: it is passed to the model
// in {validation_feedback}, so it must never contain instructions.

// ---------------------------------------------------------------------------
// Input validation (Workflow 0 and 1, profile panel edits)
// ---------------------------------------------------------------------------

/** Returns an error string for the UI, or null if the message is OK. */
export function validateMessage(text, maxChars) {
  if (typeof text !== "string" || text.trim() === "") return "Please type a message first.";
  if (text.length > maxChars) return `Your message is ${text.length} characters; the limit is ${maxChars}.`;
  return null;
}

/** Degree is optional; only the length is checked. */
export function validateDegree(text, maxChars) {
  if (text.length > maxChars) return `The degree subject is ${text.length} characters; the limit is ${maxChars}.`;
  return null;
}

/** Attribute text (from the model or a student edit). */
export function validateAttributeText(text, maxChars) {
  if (typeof text !== "string" || text.trim() === "") return "attribute is empty";
  if (text.length > maxChars) return `attribute is ${text.length} characters, limit is ${maxChars}`;
  return null;
}

// ---------------------------------------------------------------------------
// Quote matching (Workflow 2b)
// Compare after: trimming, collapsing whitespace, curly -> straight quotes,
// lower-casing. We keep a map from each normalised character back to its
// position in the original text so the UI can highlight the quote.
// ---------------------------------------------------------------------------

const SINGLE_QUOTES = /[‘’‚‛′`´]/;
const DOUBLE_QUOTES = /[“”„‟″«»]/;

/** Normalise text; map[i] = index in the original text of normalised char i. */
export function normalizeWithMap(text) {
  let norm = "";
  const map = [];
  let lastWasSpace = true; // true at the start = drop leading whitespace
  for (let i = 0; i < text.length; i++) {
    let ch = text[i];
    if (/\s/.test(ch)) {
      if (!lastWasSpace) { norm += " "; map.push(i); }
      lastWasSpace = true;
      continue;
    }
    lastWasSpace = false;
    if (SINGLE_QUOTES.test(ch)) ch = "'";
    else if (DOUBLE_QUOTES.test(ch)) ch = '"';
    // toLowerCase can (rarely) return 2 characters; map both to index i
    for (const lower of ch.toLowerCase()) { norm += lower; map.push(i); }
  }
  // drop a trailing space left by trailing whitespace
  if (norm.endsWith(" ")) { norm = norm.slice(0, -1); map.pop(); }
  return { norm, map };
}

export function normalizeForMatch(text) {
  return normalizeWithMap(String(text ?? "")).norm;
}

/** Find a quote in a message. Returns {start, end} in the ORIGINAL message, or null. */
export function findQuoteRange(message, quote) {
  const q = normalizeForMatch(quote);
  if (q === "") return null;
  const { norm, map } = normalizeWithMap(message);
  const i = norm.indexOf(q);
  if (i === -1) return null;
  return { start: map[i], end: map[i + q.length - 1] + 1 };
}

export function quoteInMessage(message, quote) {
  return findQuoteRange(message, quote) !== null;
}

// ---------------------------------------------------------------------------
// JSON parsing (all JSON steps)
// ---------------------------------------------------------------------------

/** Strip ```json fences, then JSON.parse. Returns {ok, value} or {ok:false, error}. */
export function parseJsonResponse(raw) {
  let text = String(raw ?? "").trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced) text = fenced[1].trim();
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (e) {
    return { ok: false, error: "response was not valid JSON" };
  }
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// Shape checks. A wrong shape is treated like invalid JSON (json_retry, then
// the step's fallback). Each returns {ok, value} or {ok:false, error}.

export const CLASS_LABELS = ["answer", "correction", "question"];

export function checkClassification(obj) {
  if (!isObject(obj) || !CLASS_LABELS.includes(obj.label)) {
    return { ok: false, error: 'label must be "answer", "correction" or "question"' };
  }
  return { ok: true, value: { label: obj.label, reason: String(obj.reason ?? "") } };
}

export function checkSufficiency(obj) {
  if (!isObject(obj) || typeof obj.enough !== "boolean") {
    return { ok: false, error: '"enough" must be true or false' };
  }
  return { ok: true, value: { enough: obj.enough, reason: String(obj.reason ?? "") } };
}

export function checkExtractionShape(obj) {
  if (!isObject(obj) || !Array.isArray(obj.attributes)) {
    return { ok: false, error: 'response did not contain an "attributes" list' };
  }
  return { ok: true, value: obj };
}

export function checkPathsShape(obj) {
  if (!isObject(obj) || !Array.isArray(obj.paths)) {
    return { ok: false, error: 'response did not contain a "paths" list' };
  }
  return { ok: true, value: obj };
}

export function checkSummary(obj) {
  if (!isObject(obj) || typeof obj.summary !== "string" || !Array.isArray(obj.advisor_questions)) {
    return { ok: false, error: 'response needs "summary" (text) and "advisor_questions" (list)' };
  }
  return { ok: true, value: { summary: obj.summary, advisor_questions: obj.advisor_questions.map(String) } };
}

// ---------------------------------------------------------------------------
// Profile helpers
// ---------------------------------------------------------------------------

export function findAttribute(profile, id) {
  return profile.find((a) => a.id === id) || null;
}

/** Returns a problem string for an ID ("does not exist" / "is rejected"), or null if active. */
function idProblem(profile, id) {
  const attr = findAttribute(profile, id);
  if (!attr) return `id ${id} does not exist in the profile`;
  if (attr.status !== "active") return `id ${id} is rejected, not active`;
  return null;
}

// ---------------------------------------------------------------------------
// Workflow 2b - check extracted attributes
// ---------------------------------------------------------------------------

/**
 * items: the "attributes" list from the model.
 * Returns { passed: [{index, item}], failures: ["item 2: ..."] }.
 * An item with several problems produces several lines.
 */
export function validateExtraction(items, messageText, profile, limits) {
  const passed = [];
  const failures = [];
  const usedIds = {}; // id -> item number, to stop two items changing one attribute

  items.forEach((item, i) => {
    const n = i + 1;
    const problems = [];
    if (!isObject(item)) {
      failures.push(`item ${n}: not an object`);
      return;
    }
    const action = item.action;
    if (!["add", "update", "remove"].includes(action)) {
      problems.push(`action must be add, update or remove, got ${JSON.stringify(action ?? null)}`);
    }

    // source_text: present, long enough, found in the current message
    const quote = typeof item.source_text === "string" ? item.source_text : "";
    if (normalizeForMatch(quote).length < limits.MIN_QUOTE_CHARS) {
      problems.push(`source_text is shorter than ${limits.MIN_QUOTE_CHARS} characters: ${JSON.stringify(quote)}`);
    } else if (!quoteInMessage(messageText, quote)) {
      problems.push(`source_text not found in student message: ${JSON.stringify(quote)}`);
    }

    // id: only for update/remove, must exist and be active
    if (action === "update" || action === "remove") {
      if (typeof item.id !== "string" || item.id.trim() === "") {
        problems.push(`id is missing for ${action}`);
      } else {
        const id = item.id.trim();
        const p = idProblem(profile, id);
        if (p) problems.push(p);
        else if (usedIds[id]) problems.push(`id ${id} is also used by item ${usedIds[id]}`);
        else usedIds[id] = n;
      }
    }

    // attribute text (checked for every item, as in the spec)
    const attrErr = validateAttributeText(item.attribute, limits.MAX_ATTRIBUTE_CHARS);
    if (attrErr) problems.push(attrErr);

    if (problems.length) problems.forEach((p) => failures.push(`item ${n}: ${p}`));
    else passed.push({ index: i, item });
  });

  return { passed, failures };
}

// ---------------------------------------------------------------------------
// Workflow 3c - evaluate suggested paths
// ---------------------------------------------------------------------------

/** Returns { failures: ["path 2: ..."] }. Empty list = all good. */
export function validatePaths(paths, profile, limits) {
  const failures = [];
  if (paths.length < limits.MIN_PATHS || paths.length > limits.MAX_PATHS) {
    failures.push(`expected ${limits.MIN_PATHS} to ${limits.MAX_PATHS} paths, got ${paths.length}`);
  }
  paths.forEach((p, i) => {
    const n = i + 1;
    if (!isObject(p)) { failures.push(`path ${n}: not an object`); return; }
    if (typeof p.title !== "string" || p.title.trim() === "") failures.push(`path ${n}: title is empty`);
    const cited = Array.isArray(p.cited_attribute_ids) ? p.cited_attribute_ids : [];
    if (cited.length === 0) failures.push(`path ${n}: cites no attribute IDs`);
    cited.forEach((id) => {
      const problem = idProblem(profile, String(id));
      if (problem) failures.push(`path ${n}: cited ${problem}`);
    });
  });
  return { failures };
}

/**
 * After the last attempt: remove invalid citations, drop paths with no
 * citations (or no title), keep at most MAX_PATHS.
 * Returns { kept: [{title, description, cited_attribute_ids}], dropped: ["..."] }.
 */
export function salvagePaths(paths, profile, limits) {
  const kept = [];
  const dropped = [];
  paths.forEach((p, i) => {
    const n = i + 1;
    if (!isObject(p)) { dropped.push(`path ${n}: dropped (not an object)`); return; }
    const title = typeof p.title === "string" ? p.title.trim() : "";
    const cited = Array.isArray(p.cited_attribute_ids) ? p.cited_attribute_ids.map(String) : [];
    const valid = cited.filter((id) => idProblem(profile, id) === null);
    cited.filter((id) => !valid.includes(id))
      .forEach((id) => dropped.push(`path ${n}: removed citation ${id}`));
    if (!title) { dropped.push(`path ${n}: dropped (empty title)`); return; }
    if (valid.length === 0) { dropped.push(`path ${n}: dropped "${title}" (no valid citations left)`); return; }
    kept.push({ title, description: String(p.description ?? ""), cited_attribute_ids: valid });
  });
  while (kept.length > limits.MAX_PATHS) {
    const extra = kept.pop();
    dropped.push(`dropped "${extra.title}" (more than ${limits.MAX_PATHS} paths)`);
  }
  return { kept, dropped };
}
