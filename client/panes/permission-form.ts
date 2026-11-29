// Answering a permission request from a pane, with the same rules and the same answers as
// Paseo's own chat: a question form (one or more questions with options, maybe free text), a
// plan to approve, or a tool to allow. Pure, so it can be unit tested.

export interface QuestionOption {
  label: string;
  description?: string;
}

export interface FormQuestion {
  question: string;
  header: string;
  options: QuestionOption[];
  multiSelect: boolean;
  allowOther: boolean;
  allowEmpty: boolean;
  placeholder?: string;
  dismissLabel?: string;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** The questions in a request's input, or null when it isn't a well-formed question form. */
export function parseQuestions(input: unknown): FormQuestion[] | null {
  const raw = record(input)?.questions;
  if (!Array.isArray(raw)) return null;
  const out: FormQuestion[] = [];
  for (const item of raw) {
    const q = record(item);
    if (!q || typeof q.question !== "string" || typeof q.header !== "string" || !Array.isArray(q.options)) return null;
    const options: QuestionOption[] = [];
    for (const o of q.options) {
      const option = record(o);
      if (!option || typeof option.label !== "string") return null;
      options.push({ label: option.label, ...(typeof option.description === "string" ? { description: option.description } : {}) });
    }
    out.push({
      question: q.question,
      header: q.header,
      options,
      multiSelect: q.multiSelect === true,
      allowOther: q.allowOther === true || q.isOther === true,
      allowEmpty: q.allowEmpty === true,
      placeholder: text(q.placeholder),
      dismissLabel: text(q.dismissLabel),
    });
  }
  return out.length > 0 ? out : null;
}

/** Whether a question takes typed text: it has no options, or allows an answer of one's own. */
export function showsTextInput(q: FormQuestion): boolean {
  return q.options.length === 0 || q.allowOther;
}

/** Picked option indexes per question, and typed text per question. */
export type Picks = ReadonlyArray<ReadonlySet<number> | undefined>;
export type Typed = ReadonlyArray<string | undefined>;

export function isAnswered(q: FormQuestion, index: number, picks: Picks, typed: Typed): boolean {
  const picked = picks[index];
  if (picked && picked.size > 0) return true;
  if (!showsTextInput(q)) return false;
  return Boolean(typed[index]?.trim()) || q.allowEmpty;
}

export function allAnswered(questions: readonly FormQuestion[], picks: Picks, typed: Typed): boolean {
  return questions.every((q, i) => isAnswered(q, i, picks, typed));
}

/**
 * The answers Paseo sends, by question header: the picked labels joined with ", ", or the typed
 * text (after the picks, when several may be picked).
 */
export function buildAnswers(questions: readonly FormQuestion[], picks: Picks, typed: Typed): Record<string, string> {
  const out: Record<string, string> = {};
  questions.forEach((q, i) => {
    const labels = [...(picks[i] ?? [])].map((n) => q.options[n]?.label).filter((l): l is string => l !== undefined);
    const own = typed[i]?.trim();
    if (showsTextInput(q)) {
      if (own) {
        out[q.header] = q.multiSelect ? [...labels, own].join(", ") : own;
        return;
      }
      if (q.allowEmpty && q.options.length === 0) {
        out[q.header] = "";
        return;
      }
    }
    if (labels.length > 0) out[q.header] = labels.join(", ");
  });
  return out;
}

/** Dismissing a form of only optional free-text questions submits it empty instead of refusing. */
export function submitEmptyOnDismiss(questions: readonly FormQuestion[]): boolean {
  return questions.length > 0 && questions.every((q) => q.allowEmpty && q.options.length === 0);
}

/** The next picks after tapping option `option` of question `index`. */
export function togglePick(picks: Picks, index: number, option: number, multiSelect: boolean): Picks {
  const next = [...picks];
  const current = new Set(picks[index] ?? []);
  if (multiSelect) {
    if (current.has(option)) current.delete(option);
    else current.add(option);
    next[index] = current;
  } else {
    next[index] = current.has(option) && current.size === 1 ? new Set() : new Set([option]);
  }
  return next;
}

export interface RequestAction {
  id: string;
  label: string;
  behavior: "allow" | "deny";
  variant: "primary" | "secondary" | "danger";
}

/**
 * The buttons for a request that isn't a question form: the provider's own actions when it
 * gives some, else Allow and Deny. `null` ids mean "no action id" (plain allow / deny).
 */
export function requestActions(
  actions: readonly { id: string; label: string; behavior: "allow" | "deny"; variant?: string }[] | undefined,
  labels: { allow: string; deny: string },
): { id: string | null; label: string; behavior: "allow" | "deny"; variant: RequestAction["variant"] }[] {
  if (actions && actions.length > 0) {
    return actions.map((a) => ({
      id: a.id,
      label: a.label,
      behavior: a.behavior,
      variant: a.variant === "primary" || a.variant === "danger" ? a.variant : a.behavior === "deny" ? "secondary" : "primary",
    }));
  }
  return [
    { id: null, label: labels.deny, behavior: "deny", variant: "secondary" },
    { id: null, label: labels.allow, behavior: "allow", variant: "primary" },
  ];
}

/** The text a plan request asks to approve: its plan detail, else `input.plan`. */
export function planText(request: { detail?: unknown; input?: unknown }): string | null {
  const detail = record(request.detail);
  if (detail?.type === "plan" && typeof detail.text === "string" && detail.text.trim()) return detail.text;
  const plan = record(request.input)?.plan;
  return typeof plan === "string" && plan.trim() ? plan : null;
}

/** One line saying what a tool request wants to do (the command, the file, …), if it says. */
export function requestSummary(request: { detail?: unknown; input?: unknown; description?: string }): string | null {
  const detail = record(request.detail);
  for (const key of ["command", "filePath", "query", "url", "description"]) {
    const value = detail?.[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  const input = record(request.input);
  for (const key of ["command", "file_path", "filePath", "path", "url", "query"]) {
    const value = input?.[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return request.description?.trim() || null;
}
