import { z } from "zod";
import { TeamTaskSchema, type TeamRecord, type TeamTaskSummary } from "../../shared/team/model";

const { title, assigneeId, doneCriteria, status, artifacts, dropReason, notes } = TeamTaskSchema.shape;

export const TaskAddInputSchema = z.strictObject({
  title,
  assigneeId: assigneeId.optional(),
  doneCriteria: doneCriteria.optional(),
});

export const TaskUpdateInputSchema = z.strictObject({
  taskId: TeamTaskSchema.shape.id,
  title: title.optional(),
  assigneeId: assigneeId.optional(),
  doneCriteria: doneCriteria.optional(),
  status: status.optional(),
  note: notes.element.shape.text.optional(),
  artifacts: artifacts.optional(),
  dropReason,
});

export function nextTaskId(tasks: TeamRecord["tasks"]): string {
  let highest = 0n;
  for (const task of tasks) {
    if (!/^task-[0-9]+$/.test(task.id)) continue;
    const number = BigInt(task.id.slice("task-".length));
    if (number > highest) highest = number;
  }
  return `task-${highest + 1n}`;
}

function brief(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 120 ? line.slice(0, 119) + "…" : line;
}

/** Tasks shown in one summary; the rest are counted, so a brief never grows with the ledger. */
export const MAX_SUMMARY_TASKS = 40;

/**
 * One line per task. `assigneeId` keeps the tasks assigned to that session; `mine` keeps the tasks
 * a session owns or created. Open tasks come first, then the most recently updated, and at most
 * MAX_SUMMARY_TASKS (or `max`) are listed.
 */
export function summarizeTaskLedger(
  team: Pick<TeamRecord, "tasks">,
  options?: { assigneeId?: string | null; mine?: string; openOnly?: boolean; max?: number },
): string {
  const closed = (task: TeamRecord["tasks"][number]) => task.status === "done" || task.status === "dropped";
  const max = options?.max ?? MAX_SUMMARY_TASKS;
  const tasks = team.tasks.filter(task => !(options?.openOnly && closed(task)) &&
    (options?.assigneeId === undefined || task.assigneeId === options.assigneeId) &&
    (options?.mine === undefined || task.assigneeId === options.mine || task.createdBy === options.mine));
  if (!tasks.length) return options?.openOnly ? "No open tasks." : "No tasks in the ledger.";
  const ordered = [...tasks].sort((a, b) => Number(closed(a)) - Number(closed(b)) || b.updatedAt.localeCompare(a.updatedAt));
  const lines = ordered.slice(0, max).map(task => {
    const description = [`- [${task.status}] ${task.id} ${JSON.stringify(brief(task.title))} — assignee: ${task.assigneeId ?? "unassigned"}`];
    if (task.status === "dropped" && task.dropReason) description.push(`drop reason: ${brief(task.dropReason)}`);
    const note = task.notes.at(-1);
    if (note) description.push(`last note: ${brief(note.text)}`);
    return description.join(" — ");
  });
  const hidden = ordered.length - lines.length;
  if (hidden > 0) lines.push(`- …and ${hidden} more (${ordered.slice(max).filter(task => !closed(task)).length} open); read them with team_tasks.`);
  return lines.join("\n");
}

/** What a refused completion report lists: enough to act on, without notes or artifacts. */
export function remainingTaskSummary(tasks: TeamRecord["tasks"]): TeamTaskSummary[] {
  return tasks.map(({ id, title, status, assigneeId }) => ({ id, title, status, assigneeId }));
}
