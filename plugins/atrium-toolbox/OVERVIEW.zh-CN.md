Atrium Toolbox 是 Paseo 中面向 Claude Code、Codex 和 Antigravity 的 MCP 与插件管理工具，并显示额外 Claude 和 Codex 账户的用量限额。在代理对话中，`/mcp` 可以查看、添加和移除 MCP 服务器，`/plugins` 可以浏览插件市场（marketplace）目录，并按配置（账户）安装、更新、启用或停用插件，执行前会显示确切的命令。在多账户环境中，Paseo 用量面板中的用量卡片会显示每个额外 Claude 或 Codex 账户的套餐、五小时、每周和模型专属限额。

Atrium Toolbox 可以单独使用，不需要 Atrium。它就是以前包含在 Atrium 中的工具箱和用量部分；侧边栏和分屏仍在 Atrium 中。

## MCP 和插件管理

在代理对话中，`/mcp` 和 `/plugins` 会打开 Atrium Toolbox 的完整界面。命令中心也提供相同入口。

- `/mcp` 可以查看、添加和移除 Claude Code、Codex 和 Antigravity 的 MCP 服务器。Claude 托管的连接器可以在浏览器中继续授权，其他需要登录的服务器会显示相应 CLI 的登录步骤。
- `/plugins` 按配置管理 Claude Code、Codex 和 Antigravity 插件。Claude Code 和 Codex 提供可搜索的目录和已安装列表。Claude Code 还支持启用、停用和更新插件，Antigravity 支持启用和停用。Antigravity 可以从 GitHub URL 或本地目录安装，Claude Code 可以从尚未添加的市场安装。
- Paseo 标签页会指引你前往所选主机的「设置 → 插件」。Paseo 在那里处理插件的浏览、安装和更新。
- 每个账户使用独立配置，一项操作可以应用于多个配置。每次变更都需要确认。变更插件或市场、添加 MCP 服务器时会显示各配置的执行命令、来源和警告。移除 MCP 服务器时会显示确认警告。

## 额外账户的用量限额

Paseo 的用量面板涵盖默认 Claude 和 Codex 账户。对于配置为 Paseo 提供商的其他账户，例如使用独立 `CLAUDE_CONFIG_DIR` 的 Claude 配置，Atrium Toolbox 会分别显示用量卡片。卡片保留配置名称，并显示套餐、五小时、每周和模型专属限额、重置时间及本地令牌总数。Paseo 0.17.1 还可用用量窗口长度和观测时间进行预测。详情见[用量监控文档](https://github.com/Mr-DooSun/atrium/blob/main/plugins/atrium-toolbox/docs/usage-monitor.md)。

## 从 Atrium 迁移

拆分前的 Atrium 版本包含这些界面和用量卡片。请先更新 Atrium，再安装 Atrium Toolbox：两者使用相同的用量来源 ID（Claude profiles 和 Codex profiles），因此卡片的顺序、隐藏状态和侧边栏固定都会保留；同一来源重复注册时 Paseo 会拒绝，不会出现重复卡片。Atrium 不再注册 `/mcp` 和 `/plugins`。如果在旧版 Atrium 仍启用时安装了 Atrium Toolbox 并显示为失败，请先更新 Atrium，再在「设置 → 插件」中重新加载 Atrium Toolbox。

## 环境要求

需要 Paseo 0.16.1 或更高版本。`/mcp`、`/plugins` 和用量卡片可直接使用。

- MCP 和插件管理使用守护进程主机上安装的 `claude`、`codex` 和 `agy` 命令。缺失的 CLI 会显示为未安装。
- 额外账户需要配置为 Paseo 提供商并登录，才能显示用量。

界面跟随应用语言，支持英语、韩语、日语、简体中文、西班牙语、法语、巴西葡萄牙语、俄语和阿拉伯语。

## 数据访问和限制

Atrium Toolbox 在守护进程所在主机上以当前用户的权限运行。它不会向作者发送数据，也不收集遥测信息。用量卡片和工具箱会显示账户邮箱。MCP 环境变量的值和请求头不会发送到应用，工具箱会遮盖命令输出中的令牌和其他敏感信息。

**网络请求**

- 每个额外 Claude 账户的 OAuth 令牌会发送到 `https://api.anthropic.com/api/oauth/usage`，用于查询限额，每个账户最多每分钟一次。请求拒绝重定向，Atrium Toolbox 不记录、保存或向应用返回该令牌。
- 对于 Claude 托管的连接器，守护进程把 Claude 授权链接交给 Paseo 客户端。只有你选择浏览器授权时，客户端才会打开 `claude.ai` 上的链接。

**在守护进程主机上运行的命令**

- 使用每个配置对应的环境运行 CLI。Claude Code 使用 `claude auth status`、`claude mcp`、`claude plugin` 和 `claude plugin marketplace`。Codex 使用 `codex login status`、`codex mcp`、`codex plugin` 和 `codex plugin marketplace`。Antigravity 使用 `agy --version` 和 `agy plugin`。这些命令在独立进程中运行，参数逐个传递，无需 shell。打开界面时读取列表，确认后才执行变更。CLI 可能连接其各自的服务以检查 MCP 服务器或下载插件。
- 用户确认后，Claude 托管的连接器使用所选配置运行 `claude mcp login --no-browser -- <name>`，以获取浏览器授权链接。
- 插件变更包括 `claude plugin install`、`uninstall`、`enable`、`disable`、`update` 和市场的 `add`、`remove`、`update`。Codex 支持插件的 `add`、`remove` 和市场的 `add`、`remove`、`upgrade`。Antigravity 支持插件的 `install`、`uninstall`、`enable`、`disable`。Claude Code 用 `-s` 指明范围，未添加的市场可用 `--marketplace` 指定。
- macOS 使用 `/usr/bin/security find-generic-password` 从钥匙串读取额外 Claude 账户的登录凭证。

**读取的文件**

- 从 `~/.paseo/config.json` 或 `$PASEO_HOME/config.json` 读取提供商配置。
- 从配置目录的 `.claude.json` 读取 Claude 账户状态，未指定目录时用 `~/.claude.json`。从 `oauthAccount` 读取邮箱、组织和套餐，并用 `accountUuid` 与 `organizationUuid` 的哈希识别重复账户。额外账户的令牌用量来自 `projects/` 会话日志。在 macOS 以外的平台，从凭证目录的 `.credentials.json` 读取额外账户的 OAuth 凭证。
- 从 Codex 配置目录的 `auth.json` 读取邮箱和套餐对应的令牌声明。将 `tokens.account_id` 或 ID 令牌的 `chatgpt_account_id` 与 `chatgpt_user_id` 或 `sub` 一起哈希，用于识别重复账户。两个 `chatgpt_*` 字段来自 ID 令牌中的 `https://api.openai.com/auth` 声明。额外账户的用量和限额快照来自 `sessions/` 日志。
- Claude Code 工具箱读取配置目录中的 `.claude.json` 或 `~/.claude.json`，以及会话目录下的 `.mcp.json` 中的 MCP 名称。还读取配置目录的 `plugins/known_marketplaces.json` 和各市场的 `.claude-plugin/marketplace.json`，获取插件名称、版本、作者、主页、类别和许可证。
- Codex 工具箱读取会话目录下 `.codex/config.toml` 的名称。Antigravity 工具箱读取 `~/.gemini/antigravity-cli/settings.json` 和下述两个 `mcp_config.json` 文件。

**写入的文件**

- 添加或移除 Antigravity MCP 服务器时，才会写入 `~/.gemini/config/mcp_config.json` 或 `<project>/.agents/mcp_config.json`。

**确认插件变更后，由 CLI 写入的文件**（Atrium Toolbox 不会编辑这些文件）

- Claude Code 用户范围对应配置目录的 `settings.json`，项目范围对应会话目录的 `.claude/settings.json`，本地范围对应 `.claude/settings.local.json`。从新市场安装也会把该市场加入用户设置。插件文件保存到配置目录的 `plugins` 中。
- Codex 和 Antigravity 将插件保存到各自的位置。

**保护措施和限制**

- 工具箱校验各提供商接受的来源格式，例如市场名称、GitHub URL 和已有本地目录。它会遮盖显示的 URL 和命令输出中的凭证。
- 用量卡片将额外配置与默认账户和守护进程配置的目录进行对比，根据相同目录或相同账户哈希分组。无法识别账户时按配置目录分组。原始账户 ID 和 Codex 令牌保留在守护进程主机。
- Claude 限额来自 Anthropic 的用量端点。使用 API 密钥、自定义服务地址、Bedrock、Vertex 或 Foundry 的账户不会显示该限额。凭证过期时，Paseo 会提示重新登录。
- Codex 限额来自本地会话日志中的最新快照，会显示采样时间。快照可能过期，越过重置时间后显示为 0%。
- Codex 的 MCP 服务器仅支持用户范围。需要在 CLI 中认证的 MCP 服务器会显示对应登录步骤。Antigravity 的插件目录在 Antigravity 中浏览。

Atrium（`mr-doosun/atrium`）是配套插件，提供把 Claude Code 和 Codex 的子代理显示在父代理下方的代理树侧边栏，以及并排查看多场代理对话的分屏页面。
