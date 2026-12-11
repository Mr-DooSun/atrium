import { TEAM_NAME_MAX } from "../../shared/team/model";
import { teamNameFillers } from "./strings";

export { TEAM_NAME_MAX };
/** Display width: Hangul, kana and CJK ideographs take about two Latin columns. */
const SUGGESTED_WIDTH = 32;
const width = (char: string) => /[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/u.test(char) ? 2 : 1;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s*");
// Longest phrases first so "해 주세요" wins over "주세요".
const alternatives = (words: readonly string[]) => [...words].sort((a, b) => b.length - a.length).map(escape).join("|");
const LEADING = new RegExp(`^(?:${alternatives(teamNameFillers.leading)})\\s+`, "i");
// Latin words must stand alone ("the"), Hangul endings attach to the verb ("수정하고싶어").
const latin = teamNameFillers.trailing.filter(word => /^[\x20-\x7e]+$/.test(word));
const attached = teamNameFillers.trailing.filter(word => !/^[\x20-\x7e]+$/.test(word));
const TRAILING = [new RegExp(`\\s+(?:${alternatives(latin)})$`, "i"), new RegExp(`^(?:${alternatives(latin)})$`, "i"), new RegExp(`\\s*(?:${alternatives(attached)})$`)];
const CLAUSE = new RegExp(`(?<=[.!?\u3002\uff01\uff1f])\\s+|[,;\uff0c\u3001]\\s*|\\s+(?:${alternatives(teamNameFillers.clauseJoins)})\\s+|(?<=(?:${alternatives(teamNameFillers.clauseEnds)}))\\s+`, "iu");

function strip(text: string): string {
  let result = text.replace(LEADING, "");
  // Several endings may be stacked ("...하고싶어요 please").
  for (let changed = true; changed;) {
    const before = result;
    for (const pattern of TRAILING) result = result.replace(pattern, "").trim();
    result = result.replace(/[\s.,;:!?\u2026~\u3002\u3001\uff0c\uff01\uff1f]+$/u, "");
    changed = result !== before;
  }
  return result;
}

/** A short local name derived from the goal. The user can always edit it, and while it stays
 * automatic the planner may replace it with a better one. Returns "" only for an empty goal. */
export function suggestTeamName(goal: string): string {
  // Skip lines that are only markup (a code fence, "---", "##", "1."); use the first line with words.
  const unmark = (line: string) => line.replace(/^(?:[#>*\-\u2022]+|\d+[.)])\s*/u, "").replace(/[`*_]+/g, "").trim();
  const lines = goal.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  const unmarked = lines.map(unmark).find(Boolean) ?? "";
  // The first sentence or clause usually names the work; later clauses describe how.
  const clause = unmarked.split(CLAUSE)[0] ?? unmarked;
  const cleaned = strip(clause.replace(/\s+/g, " ").trim()) || strip(unmarked) || unmarked;
  const chars = Array.from(cleaned);
  let used = 0;
  let fit = 0;
  while (fit < chars.length && used + width(chars[fit]!) <= SUGGESTED_WIDTH) used += width(chars[fit++]!);
  const named = fit === chars.length ? cleaned : (() => {
    const head = chars.slice(0, fit + 1).join("");
    const boundary = head.lastIndexOf(" ");
    const cut = (boundary >= fit / 2 ? head.slice(0, boundary) : chars.slice(0, fit).join("")).trim();
    return strip(cut) || cut;
  })();
  // Sentence case for Latin text; other scripts are unaffected.
  return named.charAt(0).toLocaleUpperCase() + named.slice(1);
}
