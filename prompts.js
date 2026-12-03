// prompts.js - loads prompt files, strips comments, fills {placeholders}.
// There is no prompt text in this file (or anywhere in the JavaScript):
// all wording lives in /prompts/*.md.

const PROMPT_DIR = "prompts/";

// A placeholder is {name} where name matches [a-z_]+. Anything else in braces
// (JSON examples, {"label": ...}, {} ...) never matches and is left untouched.
const PLACEHOLDER = /\{([a-z_]+)\}/g;

/** Raised when a prompt file is missing or uses a placeholder we don't provide. */
export class PromptError extends Error {
  constructor(message, { file, placeholder = null } = {}) {
    super(message);
    this.name = "PromptError";
    this.file = file;
    this.placeholder = placeholder;
  }
}

/** Remove every <!-- ... --> comment (notes for you, never sent to the model). */
export function stripComments(text) {
  return text.replace(/<!--[\s\S]*?-->/g, "").trim();
}

/** List the placeholder names used in a template (unique, in order). */
export function findPlaceholders(text) {
  const names = [];
  for (const m of text.matchAll(PLACEHOLDER)) {
    if (!names.includes(m[1])) names.push(m[1]);
  }
  return names;
}

/**
 * Fill {placeholders} in one pass. Values are inserted as-is and never
 * re-scanned, so a student typing "{profile}" stays literal text.
 * Throws PromptError if the template uses a name not in `vars`.
 * Returns { text, unused } where unused = provided names the file doesn't use.
 */
export function fillTemplate(template, vars, fileName = "(template)") {
  const used = findPlaceholders(template);
  const missing = used.filter((name) => !Object.prototype.hasOwnProperty.call(vars, name));
  if (missing.length) {
    throw new PromptError(
      `Prompt file "${fileName}" uses the placeholder {${missing[0]}}, which the code does not provide for this step. ` +
      `Provided: ${Object.keys(vars).join(", ") || "none"}.`,
      { file: fileName, placeholder: missing[0] }
    );
  }
  const text = template.replace(PLACEHOLDER, (_, name) => String(vars[name] ?? ""));
  const unused = Object.keys(vars).filter((name) => !used.includes(name));
  return { text, unused };
}

/** Fetch a prompt file fresh on every call (no-store), so edits show up immediately. */
export async function loadPromptFile(fileName) {
  let res;
  try {
    res = await fetch(PROMPT_DIR + fileName, { cache: "no-store" });
  } catch (e) {
    throw new PromptError(`Could not load prompt file "${fileName}" (${e.message}).`, { file: fileName });
  }
  if (!res.ok) {
    throw new PromptError(`Prompt file "${fileName}" is missing (HTTP ${res.status}).`, { file: fileName });
  }
  return res.text();
}

/** Load + strip comments + fill. Returns { file, text, unused }. */
export async function buildPrompt(fileName, vars) {
  const raw = await loadPromptFile(fileName);
  const { text, unused } = fillTemplate(stripComments(raw), vars, fileName);
  return { file: fileName, text, unused };
}

/** For opening_message.md: shown verbatim (comments removed), no placeholders filled. */
export async function loadVerbatim(fileName) {
  return stripComments(await loadPromptFile(fileName));
}
