import "./helpers/isolated-home.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerTeam, teamStoreFor } from "../server/team/index";
import { clearOwnHostId } from "../server/core/host-id";
import { plannedAgentId } from "../server/team/sessions";
import { previewTeamArchive, executeTeamArchive } from "../shared/team/archive-rpc";
import { DEFAULT_TEAM_LIMITS } from "../shared/team/model";

const hostId = "test-host", projectId = "project", workspaceId = "shared";
const ai = {providerId:"codex", modelId:"model", thinkingOptionId:null, modeId:null};
const role = {id:"role", name:"Worker", instructions:"", ai, permissions:{canDelegate:false, canCreateWorktree:false}};
const composition = {name:"Team", goal:"Goal", plannerAi:ai, leaderAi:ai, leaderInstructions:"", limits:DEFAULT_TEAM_LIMITS, roles:[role]};

test("owner RPC verifies actual closure, partial failure/retry, detached member, stale revision, and other teams", async t => {
  const home = await mkdtemp(join(tmpdir(), "atrium-archive-rpc-"));
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home; clearOwnHostId();
  t.after(async () => { if (previous === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previous;
    clearOwnHostId(); await rm(home,{recursive:true,force:true}); });
  const handlers = new Map<string,(input:never, context:never)=>Promise<unknown>>();
  registerTeam({handle(contract:{name:string}, handler:never){handlers.set(contract.name, handler);}, addHook(){return ()=>{};}} as never);
  const page = <T>(entries:T[]) => ({entries,pageInfo:{hasMore:false,nextCursor:null}});
  const agents = new Map<string, {id:string; workspaceId:string; provider:string; model:string; status:string; archivedAt:string|null;
    labels:Record<string,string>; metadata:Record<string,unknown>; pendingPermissions:unknown[]; activeTurn:null}>();
  const archived:string[] = [];
  let failId:string|null = null;
  const context = {paseo:{hosts:{list:async()=>({self:{serverId:hostId}})},
    agents:{list:async()=>page([...agents.values()].map(agent=>({agent}))),
      ref:(id:string)=>({refresh:async()=>agents.has(id)?{agent:agents.get(id)}:null,
        archive:async()=>{if(id===failId) throw Error("fixture archive failed"); const a=agents.get(id)!; agents.set(id,{...a,status:"closed",archivedAt:"2026-12-01T00:00:00Z"}); archived.push(id);}})},
    workspaces:{list:async()=>page([{id:workspaceId, projectId,status:"done", labels:[]}]),
      archive:async()=>{throw Error("Team closure must not archive workspaces");}},
  }};
  const store = await teamStoreFor(context as never,hostId);
  async function create(id:string) {
    const leaderId=plannedAgentId(hostId,id,"leader"), memberId=plannedAgentId(hostId,id,"member");
    await store.create({id, projectId, workspaceId, composition});
    await store.mutate(id,null,team=>({...team,status:"starting",leader:{id:"leader",agentId:null,workspaceId,status:"creating",createdAt:team.createdAt, ai}}));
    await store.mutate(id,null,team=>({...team,status:"active",leader:{...team.leader!,agentId:leaderId,status:"idle"},members:[
      {id:"member",agentId:memberId,workspaceId,status:"idle",createdAt:team.createdAt,ai,roleId:"role",task:"Task",parentMemberId:null,parentAgentId:leaderId}]}));
    for(const [sessionId, agentId, kind, parentAgentId] of [["leader",leaderId,"leader",null],["member",memberId,"member",leaderId]] as const) {
      // Deliberately no live parent label on member; immutable metadata still proves owner.
      agents.set(agentId,{id:agentId,workspaceId, provider:ai.providerId,model:ai.modelId,status:"idle",archivedAt:null,
        labels:{},pendingPermissions:[],activeTurn:null,metadata:{"atrium.team.session":{version:1,hostId,teamId:id,projectId,sessionId,kind,roleId:kind==="member"?"role":null,ai,resolvedModelId:ai.modelId,parentAgentId}}});
    }
    return {leaderId,memberId};
  }
  const a=await create("a"), b=await create("b");
  const call = async (name:string,value:unknown)=>handlers.get(name)!(value as never, context as never);
  const target={hostId,kind:"team" as const,id:"a"};
  const preview = async()=>{const r=previewTeamArchive.output.parse(await call(previewTeamArchive.name,target)); assert.ok(r.status==="ready"); return r.plan;};
  const before = await preview(); assert.equal(before.blockedReason,null);
  assert.deepEqual(before.agentIds,[a.leaderId,a.memberId].sort());
  failId=a.memberId;
  const partial=executeTeamArchive.output.parse(await call(executeTeamArchive.name,{...target,plan:before}));
  assert.equal(partial.status,"pending"); assert.ok(partial.status==="pending" && partial.team.status==="closing");
  assert.ok(agents.get(a.leaderId)?.archivedAt); assert.equal(agents.get(a.memberId)?.archivedAt,null);
  assert.equal((await store.get("b"))?.status,"active"); assert.equal(agents.get(b.leaderId)?.archivedAt,null);
  const stale=executeTeamArchive.output.parse(await call(executeTeamArchive.name,{...target,plan:before}));
  assert.equal(stale.status,"error");
  failId=null;
  const fresh=await preview(); assert.deepEqual(fresh.agentIds,[a.memberId]);
  const result=executeTeamArchive.output.parse(await call(executeTeamArchive.name,{...target,plan:fresh}));
  assert.ok(result.status==="completed" && result.team.status==="closed");
  assert.equal((await store.get("a"))?.status,"closed"); assert.ok(agents.get(a.memberId)?.archivedAt);
  assert.deepEqual(archived.sort(),[a.leaderId,a.memberId].sort());
  const memberTarget={hostId,kind:"agent" as const,id:b.memberId};
  const mp=previewTeamArchive.output.parse(await call(previewTeamArchive.name,memberTarget)); assert.ok(mp.status==="ready" && mp.plan.kind==="member");
  const single=executeTeamArchive.output.parse(await call(executeTeamArchive.name,{...memberTarget,plan:mp.plan}));
  assert.ok(single.status==="completed" && single.team.status==="active" && single.team.members[0].status==="archived");
  assert.equal(agents.get(b.leaderId)?.archivedAt,null);
  const restore=previewTeamArchive.output.parse(await call(previewTeamArchive.name,memberTarget));
  assert.ok(restore.status==="ready" && restore.plan.blockedReason==="historical-session");
});

test("closing a team archives sessions opened under it first, leaf-first, only with consent when used", async t => {
  const home = await mkdtemp(join(tmpdir(), "atrium-archive-rpc-extra-"));
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home; clearOwnHostId();
  t.after(async () => { if (previous === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previous;
    clearOwnHostId(); await rm(home,{recursive:true,force:true}); });
  const handlers = new Map<string,(input:never, context:never)=>Promise<unknown>>();
  registerTeam({handle(contract:{name:string}, handler:never){handlers.set(contract.name, handler);}, addHook(){return ()=>{};}} as never);
  const page = <T>(entries:T[]) => ({entries,pageInfo:{hasMore:false,nextCursor:null}});
  type A = {id:string; workspaceId:string; provider:string; model:string; status:string; archivedAt:string|null; lastUserMessageAt:string|null;
    labels:Record<string,string>; metadata:Record<string,unknown>; pendingPermissions:unknown[]; activeTurn:null};
  const agents = new Map<string, A>();
  const archived:string[] = [];
  const context = {paseo:{hosts:{list:async()=>({self:{serverId:hostId}})},
    agents:{list:async()=>page([...agents.values()].map(agent=>({agent}))),
      ref:(id:string)=>({refresh:async()=>agents.has(id)?{agent:agents.get(id)}:null,
        archive:async()=>{const a=agents.get(id)!;
          // Like Paseo's archive, refuse nothing but record order; a live child at this point is a bug.
          if ([...agents.values()].some(x=>x.labels["paseo.parent-agent-id"]===id && !x.archivedAt)) throw Error("archived a parent before its child");
          agents.set(id,{...a,status:"closed",archivedAt:"2026-12-01T00:00:00Z"}); archived.push(id);}})},
    workspaces:{list:async()=>page([{id:workspaceId, projectId,status:"done", labels:[]}]),
      archive:async()=>{throw Error("Team closure must not archive workspaces");}},
  }};
  const store = await teamStoreFor(context as never,hostId);
  const leaderId=plannedAgentId(hostId,"t","leader"), memberId=plannedAgentId(hostId,"t","member");
  await store.create({id:"t", projectId, workspaceId, composition});
  await store.mutate("t",null,team=>({...team,status:"starting",leader:{id:"leader",agentId:null,workspaceId,status:"creating",createdAt:team.createdAt, ai}}));
  await store.mutate("t",null,team=>({...team,status:"active",leader:{...team.leader!,agentId:leaderId,status:"idle"},members:[
    {id:"member",agentId:memberId,workspaceId,status:"idle",createdAt:team.createdAt,ai,roleId:"role",task:"Task",parentMemberId:null,parentAgentId:leaderId}]}));
  for(const [sessionId, agentId, kind, parentAgentId] of [["leader",leaderId,"leader",null],["member",memberId,"member",leaderId]] as const) {
    agents.set(agentId,{id:agentId,workspaceId, provider:ai.providerId,model:ai.modelId,status:"idle",archivedAt:null,lastUserMessageAt:null,
      labels:{},pendingPermissions:[],activeTurn:null,metadata:{"atrium.team.session":{version:1,hostId,teamId:"t",projectId,sessionId,kind,roleId:kind==="member"?"role":null,ai,resolvedModelId:ai.modelId,parentAgentId}}});
  }
  const extra = (id:string, parent:string, used:boolean): A => ({id, workspaceId, provider:"claude", model:"m", status:"idle", archivedAt:null,
    lastUserMessageAt: used ? "2026-12-01T00:00:00Z" : null, labels:{"paseo.parent-agent-id":parent}, metadata:{}, pendingPermissions:[], activeTurn:null});
  agents.set("tab", extra("tab", leaderId, false));
  agents.set("helper", extra("helper", "tab", true));
  const call = async (name:string,value:unknown)=>handlers.get(name)!(value as never, context as never);
  const target={hostId,kind:"team" as const,id:"t"};
  const preview = async(input:object)=>{const r=previewTeamArchive.output.parse(await call(previewTeamArchive.name,input)); assert.ok(r.status==="ready"); return r.plan;};
  const asking = await preview(target);
  assert.equal(asking.blockedReason,"foreign-descendants"); assert.deepEqual(asking.extraAgentIds,["helper","tab"]);
  // Without consent nothing is archived.
  const refused=executeTeamArchive.output.parse(await call(executeTeamArchive.name,{...target,plan:asking}));
  assert.equal(refused.status,"error"); assert.deepEqual(archived,[]);
  const agreed = await preview({...target, includeDescendants:true});
  assert.equal(agreed.blockedReason,null);
  // The parent ID is unchanged; consent must not override a cross-host link.
  agents.get("helper")!.labels["paseo.parent-server-id"] = "foreign-host";
  const changed = executeTeamArchive.output.parse(await call(executeTeamArchive.name, { ...target, includeDescendants:true, plan:agreed }));
  assert.equal(changed.status, "error");
  assert.deepEqual(archived, []);
  agents.get("helper")!.labels["paseo.parent-server-id"] = hostId;
  const result=executeTeamArchive.output.parse(await call(executeTeamArchive.name,{...target, includeDescendants:true, plan:agreed}));
  assert.ok(result.status==="completed" && result.team.status==="closed");
  // Leaf-first: the helper, then the tab it was opened from, then the team's own sessions.
  assert.deepEqual(archived.slice(0,2),["helper","tab"]);
  assert.deepEqual(archived.slice(2).sort(),[leaderId,memberId].sort());
});
