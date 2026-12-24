# base.jsonl：示範資料帶子

借來的瀏覽器版畫面對著借來源碼自己的 `serve` 模式（隔離的家目錄、假的示範倉庫 `shop`）跑一圈錄下的問與答。格式見架構頁 `0.1-骨架接縫.md`。共 742 列：呼叫 442 筆（89 個方法），訂閱 50 個（22 個方法），其餘是訂閱事件、二進位與結尾。

## 重錄

```
cd <clone>/desktop
node_modules/.bin/vite build --config config/vite.web.config.ts          # 帶錄音點的瀏覽器版
(cd src/packages/process-host && ../../../node_modules/.bin/tsx --conditions=murcott-source scripts/build-dist.mjs)
cd ..
TAPE_CHROMIUM=<chrome-headless-shell 路徑，playwright 自帶版本裝好時可省> core/rpc/tape/record/rerecord.sh <截圖目錄>
node core/rpc/tape/record/wash.mjs          # 寫出 base.jsonl，有識別資訊殘留就非零退出
```

不要用 `pnpm`。示範主機只聽 `127.0.0.1:9541`（`TAPE_PORT` 可改），不執行 `pair`。`host.sh` 用 `sandbox-exec` 擋住 `/opt`、`/usr/local`、`/Applications`（Xcode 除外）下的執行檔、Keychain 指令、真實 agent 設定目錄的讀寫與對外連線；不擋的話，主機啟動時會自己找到 Homebrew 裡的 agent CLI 並跑 `--version`。

錄音點在 `desktop/.../web/runtime/client/web-runtime-tape-tap.ts`，只是這條分支的臨時工具，沒裝 `__murTapeSink` 時什麼都不做，不要併進產品分支。

## 洗掉了什麼

`deviceToken`、`pairedDeviceId` 等配對欄位（整欄移除）；本機名稱與指紋（換假值）；家目錄與 clone 路徑（換成 `/Users/demo/…`）；`workspacePorts.scan` 裡屬於本機其他程式的監聽埠。字面搜 `token`、`pair` 仍有命中，全是能力名稱與欄位名（如 `pairing.device-key.v1`、`tokenConfigured`），沒有任何值。

## 重播時要知道的

- `github.rateLimit`、`accounts.antigravityList` 帶的是錯誤回應（示範主機裡跑不到 `gh`、讀不到 Keychain）。
- 沒有錄到：bot、群聊、自動化、聊天內容（不建立 agent 對話），這些要靠手寫示範層。
- 會改資料的按鈕（送出表單、建立、暫存、提交）一律沒按。

## 點過的地方（52 處開得出來）

start、workspace-main-terminal、right-explorer、tab-file-cart、tab-file-readme、right-explorer-search、right-source-control、tab-diff、tab-diff-all、right-agents、right-checks、right-ports、tab-new-menu、tab-pane-actions、workspace-discount、left-activity、left-tasks、left-automations、left-customize、workspace-board、new-bot、new-bot-group-folder-menu、add-project-dialog、new-worktree-dialog、project-menu、workspace-options、search-palette、onboarding-checklist、status-usage、status-resources、status-ports、status-remote、settings-open、settings-general、settings-agents、settings-ai-provider-accounts、settings-chat-ui、settings-orchestration、settings-automations、settings-mcp-servers、settings-remote-murcott-servers、settings-integrations、settings-artifacts、settings-input-editing、settings-terminal、settings-git-review、settings-appearance、settings-keyboard-shortcuts、settings-privacy-security、settings-experimental、settings-shop、settings-stats-usage

開不出來：

- `group-chat-dialog`：menu entry disabled: needs a bot
- `status-updates`：no update indicator: the host has no outbound network

另外沒有點：各對話框裡的次層分頁、設定頁內的展開項、右鍵選單、中央的瀏覽器分頁與新建檔案分頁（瀏覽器版選單裡有圖示，沒點）。

## 呼叫（方法、筆數）

| 方法 | 筆數 |
|---|---|
| `accounts.antigravityChatAuthDetect` | 1 |
| `accounts.antigravityChatAuthGet` | 1 |
| `accounts.antigravityList` | 2 |
| `accounts.list` | 3 |
| `accounts.listData` | 2 |
| `agentActivity.marks` | 2 |
| `agentActivity.orchestration` | 2 |
| `agentCliUpdate.check` | 1 |
| `agentHooks.getClaudeSideloadPolicy` | 1 |
| `agentSession.agents` | 2 |
| `agentSession.createSupport` | 20 |
| `agentSession.modelCatalog` | 90 |
| `agentSession.restartLaunchSettled` | 1 |
| `agentSession.restartResumable` | 1 |
| `aiVault.listSessions` | 2 |
| `automation.list` | 2 |
| `bitbucket.status` | 1 |
| `bots.access.list` | 1 |
| `bots.groups.list` | 3 |
| `bots.import.sources` | 1 |
| `bots.list` | 4 |
| `bots.roster` | 1 |
| `diagnostics.memory` | 2 |
| `files.listMarkdownDocuments` | 1 |
| `files.read` | 2 |
| `files.readDir` | 5 |
| `folderWorkspace.list` | 3 |
| `git.blame` | 1 |
| `git.branchCompare` | 6 |
| `git.checkIgnored` | 5 |
| `git.diff` | 2 |
| `git.status` | 4 |
| `git.upstreamStatus` | 4 |
| `github.listWorkItems` | 2 |
| `github.rateLimit` | 1 |
| `github.repoSlug` | 1 |
| `gitlab.listWorkItems` | 1 |
| `gitlab.rateLimit` | 1 |
| `host.gitBash.isAvailable` | 7 |
| `host.pwsh.isAvailable` | 7 |
| `host.wsl.isAvailable` | 7 |
| `host.wsl.listDistros` | 7 |
| `hostedReview.forBranch` | 4 |
| `hostedReview.getCreationEligibility` | 9 |
| `jira.readStatus` | 1 |
| `jira.status` | 2 |
| `linear.status` | 3 |
| `mcpServers.discover` | 1 |
| `mcpServers.list` | 1 |
| `mcpServers.sessions.stale` | 1 |
| `preflight.check` | 5 |
| `preflight.detectAgents` | 5 |
| `preflight.refreshAgents` | 1 |
| `project.list` | 3 |
| `projectGroup.list` | 3 |
| `projectHostSetup.list` | 3 |
| `repo.baseRefDefault` | 5 |
| `repo.hooksCheck` | 6 |
| `repo.list` | 5 |
| `repo.sparsePresets` | 1 |
| `repo.update` | 1 |
| `session.tabs.activate` | 2 |
| `session.tabs.createTerminal` | 1 |
| `session.tabs.list` | 6 |
| `session.tabs.listAll` | 1 |
| `session.tabs.updatePaneLayout` | 2 |
| `settings.get` | 7 |
| `settings.getTerminalQuickCommands` | 2 |
| `skills.discover` | 15 |
| `skills.planBundledMurcott` | 3 |
| `ssh.listRemovedTargetLabels` | 2 |
| `ssh.listTargetSummaries` | 3 |
| `stats.summary` | 1 |
| `status.get` | 44 |
| `terminal.inspectProcess` | 5 |
| `terminal.resolvePane` | 2 |
| `terminal.setViewerColors` | 1 |
| `terminalDaemon.limit` | 1 |
| `ui.get` | 4 |
| `ui.recordFeatureInteraction` | 20 |
| `ui.set` | 16 |
| `usage.call` | 4 |
| `workspaceCleanup.reportUnsavedEditors` | 2 |
| `workspacePorts.scan` | 7 |
| `worktree.activate` | 2 |
| `worktree.detectedList` | 7 |
| `worktree.lineageList` | 7 |
| `worktree.listRetiredNames` | 1 |
| `worktree.prefetchCreateBase` | 1 |

## 訂閱（方法、個數）

| 方法 | 個數 |
|---|---|
| `accounts.antigravityChatSignInSubscribe` | 1 |
| `accounts.antigravityLoginSubscribe` | 1 |
| `accounts.subscribe` | 3 |
| `agentCliUpdate.subscribe` | 1 |
| `agentSession.subscribeAvailability` | 10 |
| `agentSession.subscribeStatus` | 1 |
| `agentSession.subscribeTurnCompletions` | 1 |
| `files.listAll` | 1 |
| `files.searchPaths` | 1 |
| `files.watch` | 2 |
| `git.status` | 5 |
| `github.prForBranch` | 3 |
| `layout.subscribe` | 1 |
| `managedRuntime.subscribe` | 2 |
| `mcpServers.problems` | 1 |
| `repo.hooksCheck` | 4 |
| `repo.setupScriptImports` | 2 |
| `runtime.clientEvents.subscribe` | 1 |
| `session.tabs.subscribe` | 2 |
| `session.tabs.subscribeAll` | 1 |
| `settings.getAgentLaunch` | 5 |
| `terminal.multiplex` | 1 |
