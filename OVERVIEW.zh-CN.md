Atrium 适合在 Paseo 中同时运行多个代理的人。它提供代理树侧边栏：由其他代理启动的代理显示在父代理下方，Claude Code 和 Codex 的内置子代理（subagent）运行时也会作为小行显示在发起它的代理下面。分屏页面可以把多场代理对话并排放在分屏视图中。Atrium 还能显示额外 Claude 和 Codex 账户的用量限额，并通过 `/mcp` 和 `/plugins` 管理 Claude Code、Codex 和 Antigravity 的 MCP 服务器与插件。

## 代理树侧边栏

在「设置 → 侧边栏 → 侧边栏视图」中选择 Atrium。子代理显示在发起它的代理下方，支持多层嵌套以及各自的工作树工作区。每一行显示提供商和运行、等待授权或失败等状态。

- Git 会话的标题下方显示当前分支，每个关联工作树有自己的颜色。也可以在 Paseo 默认侧边栏的显示菜单中启用徽标。
- 每个项目标题前显示一个方块，标有项目名称的首字母，并使用该项目自己的颜色。该项目的分屏显示同样的方块，「隐藏的项目」中的方块会变淡。
- 拖动项目和会话调整顺序，结果会同步到各客户端。在移动端可以长按项目标题。
- 重命名工作区会更新其 Paseo 标题，各客户端都会显示新名称。
- 可以在 Atrium 侧边栏隐藏项目，并在「隐藏的项目」中恢复显示。项目、工作区、会话和文件仍可在 Paseo 中访问。归档某个会话时，如果其工作区没有其他会话，也会一并归档该工作区。归档后，侧边栏会打开同一项目的 Paseo「新建工作区」输入界面。
- 可以在会话行上永久删除会话，也可以在项目标题上将项目从 Paseo 中删除。两者都会先确认，并说明删除无法撤销。删除会话会移除该会话及其子会话和对话记录，磁盘上的文件保持不变。因此不再有会话的工作区也会一并归档，不会留在 Paseo 侧边栏中；变空的工作树会连同其文件夹一起移除，有未提交更改的则保留。删除项目会将其从 Paseo 中移除，归档其工作区和会话并停止其终端，项目文件夹保留在磁盘上。如果其中有会话正在运行，Atrium 会拒绝删除；如果项目的某个检出有未提交的更改，会拒绝删除项目；且只在其守护进程所在的主机上执行删除。
- 不属于项目的聊天集中在底部的「通用」区。默认显示最近三场对话。可通过齿轮调整显示数量，点击「显示更多」展开其余对话，也可以按主机筛选。聊天也能在其所在行永久删除，方式与树中的会话相同。没有聊天的主机提供「开始新对话」入口，远程主机需要已有聊天目录。折叠的工作区显示隐藏的会话数。网页端和桌面端会在刷新后保留折叠状态。

## 内置子代理

Claude Code 的 Agent 工具和 Codex 的子代理运行在发起它们的代理内部，Paseo 不会把它们显示为单独的会话。Atrium 会把它们作为小行列在父代理下方，代理树和"通用"中的聊天下方都会显示，包括子代理类型、任务，以及运行中或失败的标记。多个并行子代理会显示为多行，每个父代理最多六行，超出部分计为"另有运行中"。

- 已结束的子代理合并为一行计数（例如"3 个子代理已完成"）。失败的会先作为单独一行保留十分钟，每个父代理最多 20 行。汇总行最多计数 50 个，并在父代理的最后一个子代理结束 30 分钟后消失。
- 选择一行会在分屏中打开父代理，并在该子代理的调用位于已加载的对话范围内时滚动到那里。
- 折叠父代理会隐藏这些行；折叠的父代理、项目或"通用"分区在其中有子代理运行时仍显示为运行中，除非那里有更需要注意的状态，例如权限请求或失败。
- 这些行是只读的：没有菜单、拖动或删除，归档和删除时也不计为会话。
- 只显示插件所在主机上的代理的子代理。

限制：子代理自己的回合结束即视为完成，这可能早于它在后台启动的命令结束。两小时没有任何消息的子代理会显示为已完成；这只是对漏掉的结束事件的推测，子代理再次报告时该行会恢复。Atrium 重启后，原本在运行的 Claude 后台子代理会显示为已完成，早于父代理最后 50 条时间线记录的子代理不会被找到。嵌套的子代理（子代理再启动子代理）不显示。Codex 只显示子代理的标题，因为 Codex 报告的描述是一个标识符。

## 分屏

分屏界面可以并排查看来自多个项目的代理对话。从侧边栏拖入会话，或使用命令中心打开。在移动端可以使用长按菜单。

- 父代理和子代理排在一起，并使用相同的颜色。
- 每个分屏在项目名称前显示该项目的方块，颜色与侧边栏中的项目标题相同，一眼就能看出分屏属于哪个项目。家族颜色用于分屏的边框，项目颜色只用于方块。
- 每个活跃的分屏都有输入框。消息可以加入正在运行的轮次。会话变为只读后，仍可查看对话记录。分屏会显示向子代理发送指令的人，并在代理需要授权时提供原始 Paseo 对话入口。
- 在宽屏上可以将分屏排列成网格、拖动分隔线、最大化当前对话再恢复原布局。命名保存分屏组合后，可一起重新打开，也可将组合放在当前分屏的一侧，已经打开的对话保留原位。手机上可以横向翻页。

## 额外账户的用量

Paseo 的用量面板涵盖默认 Claude 和 Codex 账户。对于配置为 Paseo 提供商的其他账户，例如使用独立 `CLAUDE_CONFIG_DIR` 的 Claude 配置，Atrium 会分别显示用量卡片。卡片保留配置名称，并显示套餐、五小时、每周和模型专属限额、重置时间及本地令牌总数。Paseo 0.17.1 还可用用量窗口长度和观测时间进行预测。详情见[用量监控文档](https://github.com/Mr-DooSun/atrium/blob/main/docs/usage-monitor.md)。

## MCP 和插件工具箱

在代理对话中，`/mcp` 和 `/plugins` 会打开 Atrium 的完整界面。命令中心也提供相同入口。

- `/mcp` 可以查看、添加和移除 Claude Code、Codex 和 Antigravity 的 MCP 服务器。Claude 托管的连接器可以在浏览器中继续授权，其他需要登录的服务器会显示相应 CLI 的登录步骤。
- `/plugins` 按配置管理 Claude Code、Codex 和 Antigravity 插件。Claude Code 和 Codex 提供可搜索的目录和已安装列表。Claude Code 还支持启用、停用和更新插件，Antigravity 支持启用和停用。Antigravity 可以从 GitHub URL 或本地目录安装，Claude Code 可以从尚未添加的市场安装。
- Paseo 标签页会指引你前往所选主机的「设置 → 插件」。Paseo 在那里处理插件的浏览、安装和更新。
- 每个账户使用独立配置，一项操作可以应用于多个配置。每次变更都需要确认。变更插件或市场、添加 MCP 服务器时会显示各配置的执行命令、来源和警告。移除 MCP 服务器时会显示确认警告。

## 环境要求

需要 Paseo 0.16.1 或更高版本。代理树需要在设置中启用。分屏、用量卡片和工具箱可直接使用。

- 工具箱使用守护进程主机上安装的 `claude`、`codex` 和 `agy` 命令。缺失的 CLI 会显示为未安装。
- 工作树徽标需要守护进程主机上的 `git`。
- 额外账户需要配置为 Paseo 提供商并登录，才能显示用量。

侧边栏、分屏和工具箱跟随应用语言，支持英语、韩语、日语、简体中文、西班牙语、法语、巴西葡萄牙语、俄语和阿拉伯语。

## 数据访问和限制

Atrium 在守护进程所在主机上以当前用户的权限运行。它不会向作者发送数据，也不收集遥测信息。用量卡片和工具箱会显示账户邮箱。MCP 环境变量的值和请求头不会发送到应用，工具箱会遮盖命令输出中的令牌和其他敏感信息。

**网络请求**

- 每个额外 Claude 账户的 OAuth 令牌会发送到 `https://api.anthropic.com/api/oauth/usage`，用于查询限额，每个账户最多每分钟一次。请求拒绝重定向，Atrium 不记录、保存或向应用返回该令牌。
- 分屏通过 Paseo 守护进程读取时间线和代理的父子关系。`chat.send` RPC 将消息文本、主机 ID 和代理 ID 传给守护进程。它在调用 Paseo 代理 API 前验证目标主机、代理、工作区和项目。分屏发送限于文本，运行中的轮次会接收追加消息。
- 只要有应用打开了侧边栏，插件就保持一个用于内置子代理的守护进程事件订阅。它包含每个代理的子代理信息：ID、父代理、提供方、类型、描述、状态、时间和令牌用量，以及子代理自己的消息。这些消息在到达时即被丢弃。订阅开始时，Atrium 会列出本主机的代理，并读取每个正在运行或最近 30 分钟内更新过的代理的最后 50 条时间线记录；重新连接时，只对有子代理正在运行的父代理这样做。每 60 秒，它会刷新仍在跟踪的每个父代理，以清除已归档或已删除的父代理。这些读取最多同时进行四个。结果只保存在内存中，并发送给已连接的 Paseo 应用（应用可能运行在另一台设备上）：每个父代理最多六行运行中、20 行失败（调用 ID、类型、不超过 120 个字符的任务文本、状态、时间）、运行中的总数，以及完成计数和最后一次结束的时间。不会写入磁盘，也不会发送到其他任何地方。
- 「通用」区读取应用已配置主机的对话和工作区信息。开始聊天时，使用目标主机的现有连接打开对应聊天项目。
- 对于 Claude 托管的连接器，守护进程把 Claude 授权链接交给 Paseo 客户端。只有你选择浏览器授权时，客户端才会打开 `claude.ai` 上的链接。

**在守护进程主机上运行的命令**

- 使用每个配置对应的环境运行 CLI。Claude Code 使用 `claude auth status`、`claude mcp`、`claude plugin` 和 `claude plugin marketplace`。Codex 使用 `codex login status`、`codex mcp`、`codex plugin` 和 `codex plugin marketplace`。Antigravity 使用 `agy --version` 和 `agy plugin`。这些命令在独立进程中运行，参数逐个传递，无需 shell。打开界面时读取列表，确认后才执行变更。CLI 可能连接其各自的服务以检查 MCP 服务器或下载插件。
- 用户确认后，Claude 托管的连接器使用所选配置运行 `claude mcp login --no-browser -- <name>`，以获取浏览器授权链接。
- 插件变更包括 `claude plugin install`、`uninstall`、`enable`、`disable`、`update` 和市场的 `add`、`remove`、`update`。Codex 支持插件的 `add`、`remove` 和市场的 `add`、`remove`、`upgrade`。Antigravity 支持插件的 `install`、`uninstall`、`enable`、`disable`。Claude Code 用 `-s` 指明范围，未添加的市场可用 `--marketplace` 指定。
- 在会话目录运行只读 Git 命令 `rev-parse`、`worktree list`、`symbolic-ref`、`for-each-ref` 以读取工作树和默认分支。忽略守护进程的 `GIT_DIR` 等变量，结果短时缓存。
- 仅在你于侧边栏确认删除之后：使用守护进程自身目录运行 Paseo CLI（`paseo --home $PASEO_HOME`）。它会读取 `inspect <agent> --json`、`project ls --json`，在工作区文件夹未知时读取 `workspace ls --background --json`，然后对会话及每个子会话运行 `delete <agent> --json`，或运行 `project delete <project> --json`。删除会话后，会通过守护进程 API 归档每个不再有会话的工作区，对工作树会先在其文件夹中运行同样的 `git status`。删除项目前，会在每个工作区文件夹中运行 `git status --porcelain --untracked-files=all --ignore-submodules=none`，且不获取可选锁。守护进程 API 还会列出代理和工作区（包括已归档和后台的），以确认没有正在运行的内容。
- macOS 使用 `/usr/bin/security find-generic-password` 从钥匙串读取额外 Claude 账户的登录凭证。

**读取的文件**

- 从 `~/.paseo/config.json` 或 `$PASEO_HOME/config.json` 读取提供商配置。守护进程 API 未提供主机 ID 时，从 `$PASEO_HOME/server-id` 读取，以处理工作树徽标、项目可见性和分屏消息。
- 从配置目录的 `.claude.json` 读取 Claude 账户状态，未指定目录时用 `~/.claude.json`。从 `oauthAccount` 读取邮箱、组织和套餐，并用 `accountUuid` 与 `organizationUuid` 的哈希识别重复账户。额外账户的令牌用量来自 `projects/` 会话日志。在 macOS 以外的平台，从凭证目录的 `.credentials.json` 读取额外账户的 OAuth 凭证。
- 从 Codex 配置目录的 `auth.json` 读取邮箱和套餐对应的令牌声明。将 `tokens.account_id` 或 ID 令牌的 `chatgpt_account_id` 与 `chatgpt_user_id` 或 `sub` 一起哈希，用于识别重复账户。两个 `chatgpt_*` 字段来自 ID 令牌中的 `https://api.openai.com/auth` 声明。额外账户的用量和限额快照来自 `sessions/` 日志。
- Claude Code 工具箱读取配置目录中的 `.claude.json` 或 `~/.claude.json`，以及会话目录下的 `.mcp.json` 中的 MCP 名称。还读取配置目录的 `plugins/known_marketplaces.json` 和各市场的 `.claude-plugin/marketplace.json`，获取插件名称、版本、作者、主页、类别和许可证。
- Codex 工具箱读取会话目录下 `.codex/config.toml` 的名称。Antigravity 工具箱读取 `~/.gemini/antigravity-cli/settings.json` 和下述两个 `mcp_config.json` 文件。

**写入的文件**

- `~/.paseo/atrium/project-order.json` 或 `$PASEO_HOME` 下对应的文件保存项目和会话顺序，以及由主机与项目 ID 组成的 `hiddenProjects` 列表。删除项目时会移除该主机下对应的条目。如果文件尚不存在，会从同一守护进程目录的旧版 `nested-agents/project-order.json` 迁移一次。
- 守护进程通过布局 RPC 将本主机的会话引用、分屏布局、宽度和当前焦点保存到 `$PASEO_HOME/atrium/pane-layout/<host-hash>.json`。首次使用时可以从旧版布局迁移。
- 网页端和 Electron 使用本地存储保存侧边栏折叠状态、跨主机分屏布局及命名组合。 Paseo 将「通用」区的预览数量保存在插件的设备设置中。
- `~/.paseo-chat` 目录用于「通用」聊天。
- 添加或移除 Antigravity MCP 服务器时，才会写入 `~/.gemini/config/mcp_config.json` 或 `<project>/.agents/mcp_config.json`。

**确认插件变更后，由 CLI 写入的文件**

- Claude Code 用户范围对应配置目录的 `settings.json`，项目范围对应会话目录的 `.claude/settings.json`，本地范围对应 `.claude/settings.local.json`。从新市场安装也会把该市场加入用户设置。插件文件保存到配置目录的 `plugins` 中。
- Codex 和 Antigravity 将插件保存到各自的位置。

**保护措施和限制**

- 工具箱校验各提供商接受的来源格式，例如市场名称、GitHub URL 和已有本地目录。它会遮盖显示的 URL 和命令输出中的凭证。
- 用量卡片将额外配置与默认账户和守护进程配置的目录进行对比，根据相同目录或相同账户哈希分组。无法识别账户时按配置目录分组。原始账户 ID 和 Codex 令牌保留在守护进程主机。
- Claude 限额来自 Anthropic 的用量端点。使用 API 密钥、自定义服务地址、Bedrock、Vertex 或 Foundry 的账户不会显示该限额。凭证过期时，Paseo 会提示重新登录。
- Codex 限额来自本地会话日志中的最新快照，会显示采样时间。快照可能过期，越过重置时间后显示为 0%。
- 分屏显示 Atrium 所在主机的代理，其他主机的代理在 Paseo 中打开。
- Codex 的 MCP 服务器仅支持用户范围。需要在 CLI 中认证的 MCP 服务器会显示对应登录步骤。Antigravity 的插件目录在 Antigravity 中浏览。
