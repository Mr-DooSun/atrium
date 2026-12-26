// A team on a host without Atrium, run by the Atrium of another host: two real isolated daemons.
// How much Atrium reads from that host while nothing happens, and how soon it answers a team call
// written in a reply. node scripts/perf/remote-watch.mjs --target <before> --target <after> --port 6820
import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { startDaemon, waitFor } from "./lib/daemon.mjs";
import { parseArgs, publish, row, runJobs } from "./lib/report.mjs";

const options = parseArgs(process.argv.slice(2), { port: 6820, out: "/private/tmp/atrium-perf-results" });
const ai = { providerId: "perf", modelId: "perf", thinkingOptionId: null, modeId: null };
const IDLE_MS = 40_000; // ten polls of 4 s, and below the full read every 15 polls

async function measure(target, port) {
  const log = message => console.error(`[${target}]`, message);
  const started = await Promise.allSettled([startDaemon({ target, port, log }), startDaemon({ target, port: port + 1, atrium: false, log })]);
  const [a, b] = started.map(r => r.value);
  try {
    for (const r of started) if (r.status === "rejected") throw r.reason;
    a.cli(["host", "add", b.host, "--label", "perf-host-b"]);
    await waitFor("A lists B", () => a.client.listHosts(), hosts => JSON.stringify(hosts).includes(b.hostId), 30_000);
    const repo = join(b.home, "repos/remote");
    await mkdir(repo, { recursive: true });
    b.git(repo, "init", "-q", "-b", "main");
    await writeFile(join(repo, "sample.txt"), "Synthetic source\n");
    b.git(repo, "add", "sample.txt"); b.git(repo, "commit", "-qm", "Synthetic source");
    const project = await (await b.sdk.workspaces.create({ source: { kind: "directory", path: repo } })).refresh();
    const id = "perf-remote-team", team = (method, input = {}) => a.rpc(method, { hostId: b.hostId, id, ...input });
    const saved = (result, what) => { if (result?.status !== "saved") throw new Error(`${what}: ${JSON.stringify(result).slice(0, 300)}`); return result.team; };
    const draft = saved(await team("team.create", { projectId: project.projectId, composition: { name: "Remote team", goal: "Synthetic goal", plannerAi: ai, leaderAi: ai, leaderAiSource: "user", leaderInstructions: "Coordinate.",
      limits: { concurrentMembers: null, totalMembers: null, delegationDepth: 2 }, roles: [{ id: "builder", name: "builder", instructions: "Synthetic role", ai, permissions: { canDelegate: false, canCreateWorktree: false } }] } }), "team.create");
    saved(await team("team.approve", { expectedRevision: draft.revision }), "team.approve");
    const { leader } = await waitFor("remote leader", async () => saved(await team("team.refresh"), "team.refresh"), t => t.status === "active" && t.leader?.status === "idle" && t.leader.agentId && !t.leader.pendingMessage);
    const agent = b.sdk.agents.ref(leader.agentId), look = async () => (await agent.refresh())?.agent;
    log("remote team ready");

    // One reply with a team call: until Atrium's message with the results reaches the session.
    const answer = async () => {
      const call = `perf:say <atrium-team-call>${JSON.stringify({ tool: "team_task_add", input: { title: "Synthetic task " + randomUUID().slice(0, 8), assigneeId: null } })}</atrium-team-call>`;
      await agent.send(call, { messageId: randomUUID() });
      const from = Date.now(), mine = await waitFor("call sent", look, x => x?.lastUserMessageAt && !x.activeTurn && Date.parse(x.lastUserMessageAt) > from - 1000, 10_000, 50);
      await waitFor("results message", look, x => x.lastUserMessageAt !== mine.lastUserMessageAt, 90_000, 50);
      const took = Date.now() - from;
      await waitFor("settled", look, x => !x.activeTurn, 10_000, 50);
      return took;
    };
    const quick = [];
    for (let i = 0; i < 6; i++) { quick.push(await answer()); await delay(700 * i); } // starts at different points of the 4 s poll
    log("answers right after another turn " + quick.join(" "));
    await delay(6000);
    await a.rpc("perf.probe", { op: "reset" });
    await delay(IDLE_MS);
    const s = await a.rpc("perf.probe", { op: "snapshot" });
    const sum = (map, test) => Object.entries(map).filter(([k]) => test.test(k)).reduce((n, [, v]) => n + v, 0);
    const quiet = [];
    for (let i = 0; i < 2; i++) { quiet.push(await answer()); await delay(i ? 0 : 9000); }
    const { tasks } = saved(await team("team.refresh"), "team.refresh");
    const label = "nothing happens on the other host", perMinute = 60_000 / IDLE_MS;
    return { commit: a.measured.commit, rows: [
      row(label, "requests (those to the other host come wrapped)", "per minute", sum(s.counts, /^daemon\.request /) * perMinute),
      row(label, "received", "KB per minute", sum(s.bytes, /^daemon\.receive /) / 1024 * perMinute),
      row("team call in a reply", "results back, session just worked", "ms", quick, "time"), row("team call in a reply", "results back, after a quiet time", "ms", quiet, "time"),
      row("team call in a reply", "tasks made by 8 calls", "tasks", tasks?.length ?? -1) ],
      notes: [`answers ${[...quick, ...quiet].join(" ")} ms`, `requests in ${IDLE_MS / 1000} s ${JSON.stringify(Object.fromEntries(Object.entries(s.counts).filter(([k]) => k.startsWith("daemon.request"))))}`] };
  } finally { await Promise.allSettled([a?.stop(), b?.stop()]); }
}
const jobs = options.targets.map((target, i) => () => measure(target, options.port + i * 2));
await publish("remote-watch", options, await runJobs(jobs));
