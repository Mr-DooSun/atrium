# Listing and discoverability audit (paseo.sh/plugins)

Date: 2026-12-05. Registry state read: `getpaseo/plugins` on `main`, and the live site paseo.sh.
Scope: how the registry search works, where Atrium's listing is weak, and proposed text for v0.13.0. Nothing outside `docs/` was edited. README, OVERVIEW and the manifest changes below are **proposals for the orchestrator to apply**.

## 1. How listing and search work

### 1.1 What reaches the site

- The site is built from a static `index.json` plus one detail JSON per plugin (`getpaseo/plugins` `PROTOCOL.md:11-16`; `scripts/build.ts` writes `dist/index.json`). The daemon never reads the index (`PROTOCOL.md:17`).
- Index text fields come from the pinned artifact's `paseo-plugin.json` (`README.md`, "Plugin metadata"): `name`, `description`, `translations`, `icon`, `media`, `requirements`. The registry record can override per field through `listing.*`.
  - For a Git artifact the description is `listing.description`, else the manifest `description` (`scripts/lib/metadata.ts:135-137`).
- `OVERVIEW.md` (and `OVERVIEW.<locale>.md`) is published only in the **detail** document as `readme` / `overviewTranslations` (`PROTOCOL.md:308-355`; `README.md`, "Authors can ship OVERVIEW.md").
- The registry record (`plugins/mr-doosun/atrium.json`) holds only the pin, categories and the review scorecard. There is no `keywords`, `tags` or `summary` field anywhere in the published schema (`@getpaseo/protocol/dist/plugin-registry.js:30-66`: `PublishedPluginSchema` has `id`, `name`, `description`, `translations`, `license`, `categories`, `author`, `repository`, `artifact`, plus media, funding, review data).
- Limits: `description` is a plain `z.string()` with no maximum (`plugin-registry.js:36`). A translation is `{name?, description?}`, each a non-empty trimmed string (`scripts/lib/translations.ts:34-42`). Locale tags must be canonical (`zh-CN`, `pt-BR`, `fr`; not `zh-cn`, not `en`) (`README.md`, "Listing translations"). REVIEW.md asks for "a one-sentence description" and English defaults for new listings (`REVIEW.md`, "Complete the listing" and "Translated listings").

### 1.2 How the site search matches (from the live JS bundle, `https://paseo.sh/assets/index-O1_52JW7.js`)

I read the minified client; function names are minified, so cite by behavior:

- Searched fields, in three groups plus a combined fallback (`Yee`/`Kee`):
  1. **name**: localized name, English name, and the slug (`atrium`).
  2. **author and id**: author display name, GitHub login, full id (`mr-doosun/atrium`).
  3. **description**: localized description and English description.
  4. all of the above combined.
- Results are sorted by field group first (name matches before author, author before description), then by match tier.
- The query is split on whitespace. **Every token must match** (AND). Each token is a case-insensitive **substring** match; no subsequence match (`subsequence:false`) and no typo tolerance for plugins. Tiers: whole word, then word prefix, then word suffix, then mid-word.
  - So `subagent` does **not** match the text `sub-agents`, and `sub-agent` does not match `subagents`. Both spellings must appear if both are to be found.
  - `agent tree` matches only text that contains both `agent` and `tree` somewhere in one field group.
- **Not searched:** categories (filter only), the overview text (`OVERVIEW.md`), the README, the changelog, the review notes, media, requirements.
- The English text is always searched in addition to the UI language's translation, so adding translations never hides English terms. A translation only adds new searchable text for people using that locale.
- paseo.sh page language: only `en` and `zh-CN` routes exist (`/zh-CN/plugins` returns 200; `/ko`, `/ja`, `/es`, `/fr`, `/pt-BR`, `/ru`, `/ar`, `/de` return 404). The registry still accepts any canonical tag, and the Paseo app may read other locales, but I could not verify that the app does. Extra locales are cheap and harmless; their value on paseo.sh itself today is nil beyond `zh-CN`.

### 1.3 What web search engines see

- The listing page `https://paseo.sh/plugins/mr-doosun/atrium` is server-rendered: `<title>Atrium – Paseo plugin</title>`, `<meta name="description">` and `og:description` are the manifest `description`, and **the whole `OVERVIEW.md` text is present in the HTML** (I confirmed "Atrium is for people…" and "Agent tree sidebar" are in the response). So for Google-style search the overview matters; for the in-site search box only the name, author and description matter.
- hreflang alternates are emitted only for locales the listing has (`en`, `zh-CN`).

### 1.4 What the review rules constrain (`REVIEW.md`)

- OVERVIEW must "omit installation commands, badges, changelogs, contributing and license sections, marketing, and unsupported claims"; setup (accounts, tools) is allowed, install commands are not. The current OVERVIEW has no `paseo plugin add` and no `npm install` (checked with grep). Keep it that way.
- Overview style from `README.md`: plain factual language, sentence case, **no em dashes**, no filler.
- Data access must be explained; Atrium's section is accurate today and needs one added bullet for the new feature (section 5.3).
- A Git listing is **never auto-bumped** (`REVIEW.md`, "From submission to review"). The live listing still pins **v0.11.0** (`b5c27aa`, `plugins/mr-doosun/atrium.json`). v0.12.0 is not listed either. New text only goes live after a manual update request for the v0.13.0 tag/commit.

## 2. Where Atrium stands against others

Live index snapshot: 794 listings, collected from the SSR page of `paseo.sh/plugins`. Counts below are how many **descriptions** contain each term (case-insensitive substring), i.e. what the search can hit:

| Term | Listings | Atrium today |
| --- | --- | --- |
| sidebar | 64 | no |
| session | 72 | no |
| pane | 45 | no |
| tree | 45 | no |
| codex | 42 | no |
| worktree | 26 | no |
| Claude Code | 24 | no |
| MCP | 15 | no |
| subagent | 13 | no |
| sub-agent | 4 | yes |
| usage limit | 5 | no |
| multi-agent | 3 | no |

Atrium's current description ("Run many Paseo agents without losing track: sub-agents nest under their parent and chats open side by side.", 107 characters) is only findable by `sub-agent`, `agent`, `nest`, `chats`, `side by side`, `track`. Typing `sidebar`, `tree`, `panes`, `worktree`, `mcp`, `claude`, `codex`, `subagent` or `usage` does **not** find Atrium (only the slug `atrium` and author hit other fields).

Comparable listings and what they say:

- `nightwatcher314/tree-sidebar`: "An agent tree sidebar for Paseo: sub-agents nest under the agent that started them, even across git worktrees and projects…" Same idea as Atrium, uses "agent tree sidebar", "sub-agents", "worktrees".
- `aborakati/workspace-activity`: "…panels that group agents into a tree with status, activity, and transcripts."
- `geongyu09/agent-dashboard`: "…live tree of cards with status, model, context use…"
- `jjayjackie/session-manager`: "…subagent & swarm trees, usage analytics…, MCP servers, and agent plugins". Uses "subagent" (no hyphen) and names "Claude Code, Codex, and Antigravity".
- `casonmo/bytheway`: "…live tool activity, subagent management…".
- `donghakang/panel-split` and `minleev5/paseo-deck`: "split view", "side by side", "multiple workspaces".
- `anh-chu/overseer`: "See who is doing what across AI sessions…", with `sidebar` and `orchestration` categories.
- `hichamboushaba/keep-awake`: mentions "agents and their subagents".

Observations:

1. Competitors state the provider names (`Claude Code`, `Codex`), the UI nouns (`sidebar`, `tree`, `panes`, `split view`) and the feature words (`worktree`, `MCP`, `usage`) in the one searchable sentence. Atrium spends its sentence on a benefit phrase.
2. The new feature is exactly the term other plugins already claim (`subagent`). Atrium's current text only has the hyphenated `sub-agents`, and that word means a different thing in Atrium's existing docs (Paseo child agents). With v0.13.0 both meanings exist, so both spellings and a short disambiguation are justified.
3. Atrium's categories (sidebar, workspaces, orchestration, utils) are right. Categories are not searched, so they don't need changes.

## 3. Gaps in indexed fields (current vs search terms)

Terms a user would plausibly type, and whether they match `name`, `author/id` or `description` today:

| User types | Today | Why |
| --- | --- | --- |
| subagent | no | only `sub-agents` present |
| sub-agent / sub agent | yes (`sub-agent`; `sub`+`agent`) | |
| agent tree | no (`tree` absent) | |
| multi-agent / multi agent | no | |
| split view | no | |
| panes / pane | no | |
| worktree | no | |
| usage limits / usage | no | |
| MCP / MCP manager | no | |
| Claude Code | no | |
| Codex | no | |
| sidebar | no | |
| session / sessions | no | |

Fields that exist but are **not** searched: the whole OVERVIEW (so keywords added there help only web search engines), README, categories, review notes.

Other gaps:

- The manifest `translations` has `zh-CN` only. The app and OVERVIEW are written for nine languages (en, ko, ja, zh-CN, es, fr, pt-BR, ru, ar).
- `OVERVIEW.md` opening paragraph does not name `subagent`, `Claude Code`/`Codex` subagents, `split view`, `worktree`, or `multi-agent`, and says "Sub-agents" for the Paseo child-agent concept, which becomes ambiguous next to the new built-in subagent rows.
- The README feature list has no entry for the subagent rows (README is not indexed by the site, but it is what GitHub search and the repo page show).
- The listing's first image is the card thumbnail (`media[0]`, `assets/listing-01-agent-tree.jpg`). It is the right slot to show the new rows, but it was captured before this feature.

## 4. Proposed manifest text

All description strings are one sentence. Latin terms (`Claude Code`, `Codex`, `MCP`, `worktree`, `subagent`) are kept as written in each language because people search for them that way.

### 4.1 `description` (English default)

```
Multi-agent sidebar for Paseo: an agent tree with Claude Code and Codex subagents (sub-agents) under their parent, split-view panes, worktree badges, usage limits and an MCP manager.
```

182 characters. Matches: subagent, sub-agent, multi-agent, multi agent, agent tree, tree, split view, pane(s), worktree, usage limit(s), MCP, Claude Code, Codex, sidebar (checked with the same substring rules the site uses). Does not match `session`; adding it would push the sentence to a second clause, so I left it out.

Shorter fallback (148 characters) if the card clamps hard: `Agent tree sidebar for Paseo: Claude Code and Codex subagents nest under their parent, with split-view panes, worktree badges, usage limits and MCP.` It loses `sub-agent` and `multi-agent`.

Optional, not recommended: a keyword-bearing `name` such as "Atrium: agent tree and panes". Name matches rank first, but it changes the brand shown on the card and in the install command is unaffected. Keep `Atrium`.

### 4.2 `translations` (replace the existing block)

Only `description` is given; `name` falls back to `Atrium` per field (`README.md`, "Listing translations"). These are my drafts; the Latin product names stay. Have a native speaker for ko and ja check wording before release (I can't verify idiom).

```json
"translations": {
  "ko": { "description": "Paseo용 멀티 에이전트 사이드바: 에이전트 트리에서 Claude Code와 Codex 서브에이전트(하위 에이전트)를 부모 아래에 묶어 보여 주고, 분할 보기 패널, worktree 배지, 사용량 한도, MCP 관리를 제공합니다." },
  "ja": { "description": "Paseo向けのマルチエージェント用サイドバー: エージェントツリーでClaude CodeとCodexのサブエージェントを親の下にまとめ、分割ビューのペイン、worktreeバッジ、使用量の上限、MCP管理を備えます。" },
  "zh-CN": { "name": "Atrium", "description": "Paseo 多代理侧边栏：代理树把 Claude Code 和 Codex 的子代理（subagent）显示在父代理下方，并提供分屏面板、工作树（worktree）徽标、用量限额和 MCP 管理。" },
  "es": { "description": "Barra lateral multiagente para Paseo: árbol de agentes con los subagentes de Claude Code y Codex bajo su agente principal, paneles en vista dividida, insignias de worktree, límites de uso y gestor de MCP." },
  "fr": { "description": "Barre latérale multi-agents pour Paseo : arbre d'agents avec les sous-agents de Claude Code et Codex sous leur parent, volets en vue partagée, badges de worktree, limites d'usage et gestionnaire MCP." },
  "pt-BR": { "description": "Barra lateral multiagente para Paseo: árvore de agentes com os subagentes do Claude Code e do Codex abaixo do agente pai, painéis em visão dividida, selos de worktree, limites de uso e gerenciador de MCP." },
  "ru": { "description": "Боковая панель для нескольких агентов в Paseo: дерево агентов с субагентами Claude Code и Codex под родительским агентом, панели в разделённом виде, значки worktree, лимиты использования и менеджер MCP." },
  "ar": { "description": "شريط جانبي لتعدد الوكلاء في Paseo: شجرة وكلاء تعرض الوكلاء الفرعيين (subagents) في Claude Code وCodex تحت الوكيل الأصلي، مع لوحات بعرض مقسّم وشارات worktree وحدود الاستخدام ومدير MCP." }
}
```

Notes:

- The existing `zh-CN` entry already has `"name": "Atrium"`; keep it as is.
- Each locale description includes the Latin terms `Claude Code`, `Codex`, `MCP`, `worktree`, and (ko, zh-CN, ar) `subagent`, because English text is searched anyway and users in those locales often type the English term.
- Validator rule: locale keys must be canonical and not `en`; descriptions must be non-empty strings (`scripts/lib/translations.ts`). I did not run the registry validator.
- Because only `zh-CN` routes exist on paseo.sh today, treat the other seven locales as optional, forward-looking text. If the user wants minimal change: ship English plus the updated `zh-CN` only.
- Optional per-locale overviews (`OVERVIEW.<locale>.md`) fall back to the whole English overview when missing (`PROTOCOL.md:318-319`). `OVERVIEW.zh-CN.md` exists; update it with the same two changes as in section 5 (translation below). Don't add other locale overviews unless they will be maintained.

## 5. Proposed OVERVIEW changes

### 5.1 New opening paragraph for `OVERVIEW.md` (replaces the current first paragraph)

```md
Atrium is for people who run many agents at once in Paseo. It adds an agent tree sidebar where agents started by other agents nest under their parent, and where the built-in subagents of Claude Code and Codex show as small rows under the agent that launched them while they run. The Panes screen opens many agent chats side by side in a split view. Atrium also shows usage limits for your extra Claude and Codex accounts, and its `/mcp` and `/plugins` screens manage MCP servers and plugins for Claude Code, Codex and Antigravity.
```

Why: it names `agent tree`, `sidebar`, `subagents`, `Claude Code`, `Codex`, `split view`, `usage limits`, `MCP`. The page's own text is what web search engines read, because paseo.sh renders the overview into the HTML. It keeps each claim to something the plugin does.
It also introduces the two meanings once: "agents started by other agents" (Paseo child sessions, the existing tree) vs "built-in subagents" (the new rows).

### 5.2 New section "Built-in subagents" (insert after "Agent tree sidebar", before "Panes")

Written from `docs/design/subagent-rows.md` (v0.13.0 design). **Verify numbers against the final implementation before applying** (row cap of 6, 10 min for failures, 30 min for the done line, click behavior).

```md
## Built-in subagents

Claude Code's Agent tool and Codex's subagents run inside the agent that started them, so Paseo does not show them as sessions of their own. Atrium lists them as small rows right under their parent in the agent tree, with the subagent's type and task description and a mark for running or failed. Several parallel subagents show as several rows, up to six per parent, and any beyond that count as "more running".

- Finished subagents fold into one line that counts them (for example "3 subagents done"). A failed one stays visible for ten minutes first. The summary line disappears 30 minutes after the last subagent ends.
- Select a row to open the parent agent in Panes, scrolled to that subagent's call when it is in the loaded part of the chat.
- Collapsing the parent hides its rows. A collapsed parent still shows as running while one of its subagents runs.
- These rows are read-only. They have no menu, drag or delete, and they do not count as sessions when you archive or delete.

Limits: a subagent counts as done when its own turn ends, which can be before a command it started in the background finishes. Subagents that were running while Atrium restarted show as done. Nested subagents (a subagent that starts another) are not shown. For Codex only the subagent's label is shown, because Codex does not report a task description.
```

Style check: no em dashes, no install commands, sentence case headings.

### 5.3 Data access addition (keep the section accurate)

In "Data access and limits", **Network requests the plugin makes**, add after the Panes bullet:

```md
- The sidebar reads the built-in subagent events that the Paseo daemon sends for every agent: the parent agent, the subagent's type and description, and whether it is running, done, failed or canceled. The subagents' own messages in those events are discarded without being stored or sent to the app. When the plugin starts it also reads the last 50 timeline entries of agents that are running or were active in the last 30 minutes, to find subagents that began earlier. Nothing is written, and nothing leaves the daemon host.
```

Also add one sentence to the first paragraph's "sends nothing" claim only if needed; the existing "sends nothing to its author and collects no telemetry" stays true.

Check against `server/subagents.ts` before applying (the design says a global observe subscription plus a seed read; confirm the 50/30-minute numbers).

### 5.4 `OVERVIEW.zh-CN.md` (same two changes)

Opening paragraph:

```md
Atrium 适合在 Paseo 中同时运行多个代理的人。它提供代理树侧边栏：由其他代理启动的代理显示在父代理下方，Claude Code 和 Codex 的内置子代理（subagent）运行时也会作为小行显示在发起它的代理下面。Panes 页面可以把多场代理对话并排放在分屏中。Atrium 还能显示额外 Claude 和 Codex 账户的用量限额，并通过 `/mcp` 和 `/plugins` 管理 Claude Code、Codex 和 Antigravity 的 MCP 服务器与插件。
```

New section (after the agent-tree section):

```md
## 内置子代理

Claude Code 的 Agent 工具和 Codex 的子代理运行在发起它们的代理内部，Paseo 不会把它们显示为单独的会话。Atrium 会把它们作为小行列在父代理下方，显示子代理类型、任务描述，以及运行中或失败的标记。多个并行子代理会显示为多行，每个父代理最多六行，超出部分计为"另有运行中"。

- 已结束的子代理合并为一行计数（例如"3 个子代理已完成"）。失败的会先保留十分钟。最后一个子代理结束 30 分钟后，汇总行消失。
- 选择一行会在 Panes 中打开父代理，并在该子代理的调用位于已加载的对话范围内时滚动到那里。
- 折叠父代理会隐藏这些行；折叠的父代理在其子代理运行时仍显示为运行中。
- 这些行是只读的：没有菜单、拖动或删除，归档和删除时也不计为会话。

限制：子代理自己的回合结束即视为完成，这可能早于它在后台启动的命令结束。Atrium 重启时仍在运行的子代理会显示为已完成。嵌套的子代理（子代理再启动子代理）不显示。Codex 只显示子代理的标签，因为 Codex 不提供任务描述。
```

And the matching data-access bullet in Chinese:

```md
- 侧边栏读取 Paseo 守护进程为每个代理发送的内置子代理事件：父代理、子代理的类型和描述，以及它是运行中、已完成、失败还是已取消。事件中子代理自己的消息会被直接丢弃，不会保存，也不会发送给应用。插件启动时，它还会读取正在运行或最近 30 分钟内活动过的代理的最后 50 条时间线记录，以找出更早开始的子代理。不会写入任何内容，数据也不会离开守护进程所在的主机。
```

## 6. README tweak (not indexed by the site; shown on GitHub)

1. Intro sentence (line 3), proposed:

   ```md
   A Paseo plugin for working with many agents at once: an agent tree sidebar that also shows Claude Code and Codex subagents under their parent, split-view panes, usage limits for additional Claude and Codex accounts, and `/mcp` and `/plugins` screens for every configured agent CLI.
   ```

2. In "Features", after the **Agent tree sidebar** bullet, add:

   ```md
   - **Built-in subagents.** Claude Code Agent-tool and Codex subagents appear as small rows under the agent that started them, with their type, task and running or failed state. See [OVERVIEW.md](OVERVIEW.md#built-in-subagents).
   ```

3. Suggest, as repo settings (not files): GitHub topics `paseo`, `paseo-plugin`, `claude-code`, `codex`, `subagents`, `sidebar`, `mcp`. GitHub's repo search does index topics. `README.md` already contains `paseo plugin add`, which is fine because README is not used as the listing overview (`README.md`, "READMEs are never used for overview content automatically").
4. The README says "From the Paseo plugin registry, once the listing is published" but the listing is published already. Optional wording fix: "From the Paseo plugin registry:".
5. The README feature line says "The sidebar and the toolbox are available in English, Korean…"; it could say "panes" too, as OVERVIEW does. Minor.

## 7. Release steps that affect discoverability

1. Apply manifest and OVERVIEW changes in the same commit as the v0.13.0 release (the registry reads `paseo-plugin.json`, `OVERVIEW.md`, `OVERVIEW.<locale>.md` from the **pinned commit**).
2. Re-capture `assets/listing-01-agent-tree.jpg` (the card thumbnail) with subagent rows visible, or add `assets/listing-06-subagent-rows.jpg` after it. `media` entries must be png, jpg, jpeg, webp or gif (no SVG), and the asset must be in the commit (`README.md`, "Plugin metadata"; `REVIEW.md`, "Images and media").
3. A Git listing is not bumped automatically: after tagging v0.13.0, file a manual-update submission (issue on `getpaseo/plugins`, as the README describes for existing Git plugins) with the tag/commit. Until it is reviewed and merged, paseo.sh keeps showing v0.11.0 text. The review will re-check the `review` scorecard; note the new capability in the PR text: the plugin now reads built-in subagent events and recent timeline tails (read-only).
4. Keep `requirements.paseo` accurate. `observeEvents` for `agent.provider_subagents.update` is in `@getpaseo/client` 0.16.1 (the version in `node_modules`), matching the current `>=0.16.1`.
5. After the registry PR merges, verify with a search on `paseo.sh/plugins?q=subagent` (and `q=agent tree`, `q=split view`, `q=worktree`, `q=mcp`). The exact query-string name is my assumption; use the site's own search box if it differs.

## 8. Summary of recommended changes

| File | Change |
| --- | --- |
| `paseo-plugin.json` | New English `description` (182 chars); `translations` for ko, ja, zh-CN, es, fr, pt-BR, ru, ar (zh-CN text revised) |
| `OVERVIEW.md` | New opening paragraph; new "Built-in subagents" section; one data-access bullet |
| `OVERVIEW.zh-CN.md` | Same three changes in Chinese |
| `README.md` | Intro sentence; one feature bullet; optional wording fix |
| Repo settings | GitHub topics |
| Assets | New or re-captured screenshot showing subagent rows |
| Registry | Manual-update submission after the v0.13.0 tag |

## 9. Caveats

- Search rules were read from the minified production bundle on 2026-12-05. The site can change them; the rule that only name, author/id and description are searched is the one most worth re-checking before relying on it.
- I did not run the registry validator or build the index; length and locale limits come from reading the schema and `scripts/lib`. There is no maximum description length in the schema, but the card likely truncates long text visually, so the most important terms are in the first ~110 characters of the proposed sentence (`Multi-agent sidebar for Paseo: an agent tree with Claude Code and Codex subagents (sub-agents)…`).
- Translations other than `zh-CN` are my drafts and have not been reviewed by a native speaker.
- The "Built-in subagents" text describes the design, not the shipped code. Verify against the implementation.
