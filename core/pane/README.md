# 主機端終端窗格

畫面 → 主機 RPC → 此層 → `terminals`。視窗擁有訂閱，不擁有終端的生命週期：關視窗只放手；明確關終端或分頁才結束程式。

| 檔案 | 責任 |
| --- | --- |
| `frames.mjs` | 16 位元組檔頭、操作碼與 JSON 框；拒絕不完整或無法精確計數的序號。 |
| `streams.mjs` | 一條連線一個多工器。先回訂閱與空快照，再把重畫當輸出；UTF-8 跨批解碼，輸出序號計 UTF-16 碼元。 |
| `tabs.mjs` | SQLite 持久保存每個工作區的分頁、選取、版面與後端對應；開啟時和後端清單對帳。 |
| `layout.mjs` | 一個分頁的分割樹：切開一片葉子、剪掉已關的、讓版面剛好對上現有的窗格。純函數。 |
| `groups.mjs` | 分頁群、群的排列與群內順序：放入、排序、拆群、清掉空群。純函數。 |
| `colors.mjs` | 把畫面回報的終端顏色換成 `{fg,bg,cursor?}`；讀不懂就回 `null`。 |
| `unbuilt.mjs` | 畫面會呼叫、主機還沒做的終端方法，逐一登記成講得出原因的拒絕。 |
| `rpc.mjs` | 登記分頁及終端方法、兩種分頁訂閱、多工訂閱。一次性輸入不依賴已有的串流。 |
| `echo-terminals.mjs` | 記憶體回聲裝置。打字、換行、退格、改尺寸都不執行命令；重接會補目前這行。 |

**接線。** 用同一個 `terminals = createEchoTerminals()` 呼叫 `tabs = await openTabBook({path, terminals, resolveCwd})` 與 `registerPaneRpc(host, {tabs, terminals})`。由主機傳入狀態目錄內的資料庫路徑；測試可用 `:memory:`。主機停止時先中止訂閱，再 `tabs.close()`。換真後端只要替換該物件：實作 create、list、inspect、kill、attach；attach 的結果提供 onData、onClose、write、writeAutomatic、resize、consumed、detach。後端要保留註冊 onData 前的初始重畫；放手不得殺程式，list 必須是完整清單而非分頁。可注入 `ids()`、`clock()` 重現識別與版本。

**能力與邊界。** 只協商 `ackOutput:1`。畫面 Ack 的 bytes 是已畫輸出內容的位元組增量，不是輸出序號；本層按完整框換算回後端原始位元組。不支援輸入回執、暫停、節奏、來源範圍 Ack、遠端觀看或視窗認領。不接受畫面給的啟動命令。不代填程序證據。回聲裝置不跨主機行程保存，沒有完整歷史；空快照後重畫及真機畫面是否會閃，要用實際桌面和後端驗收。

**代理分頁。** `openTabBook({…, agents})` 帶了 `core/agent/service.mjs` 的 `openAgents(…)` 時，`createTerminal` 接受 `agent`（可同時帶相同的 `launchAgent` 與 `agentPrompt`），指令由主機組；沒帶 `agents` 時照舊拒絕。一個代理分頁就是一個席位，席位編號是 `parentTabId`。分頁輸出多 `launchAgent`，席位狀態有對應的詞時多 `agentStatus`（換算在 `core/agent/status.mjs`）。席位的樣子變了，所屬工作區的版本加一並發一次 `updated`；沒變不發。關分頁先結束終端，再由驅動器自己看見終端已結束、收掉席位；發件匣裡還沒送的標為取消。主機重啟時先對帳分頁，再把分頁對回席位；已沒有分頁的席位只留歷史，不再查看。收尾順序：先 `tabs.close()`，再 `agents.close()`。信任資料夾與許可的視窗都由使用者在終端裡回答，這裡只標狀態。

**分割。** `terminal.split {terminal, direction}` 在同一個分頁裡多開一個一般 shell：同 `parentTabId`、新 `leafId`；`vertical` 在右、`horizontal`（預設）在下。從來源終端目前的資料夾開始，後端說不出來就用它當初的資料夾。代理分頁裡分割出來的也是 shell，席位只跟著代理自己那一格。同一分頁的窗格共用一份版面，樹上的葉子永遠剛好是現有的窗格；畫面送來漏了某一格的舊版面時，保留主機的樹。`session.tabs.close` 帶分頁編號關整個分頁，帶列編號（`分頁::葉`）或 `leafId` 只關一格。正在關的窗格從那一刻起不出現在任何回答裡，否則畫面會把它畫回來；後端結束不了它時才放回去。關掉的窗格另列在 `retiredTerminalSurfaces`（每個工作區留最近 64 個）：畫面把只是沒出現的窗格當成弄丟的，會自己補回一個死分頁，看到這份名單才放手。

**分頁群與順序。** 群、群的排列、每群的順序都存在帳本裡；拖曳排序、換群、拆群走 `session.tabs.move`，把一格移成新分頁走 `movePaneToNewTab`（代理那一格不能移，席位編號就是它的分頁）。釘選的分頁排在同群最前面，取消釘選就落到釘選段之後，與畫面自己排的一致。畫面在還沒有任何群時會自己造一個編號，並在 `createTerminal` 的 `targetGroupId` 帶上它；主機不認得時放進自己的群，回答與快照寫主機的編號。

**改名、顏色、釘選。** 跟著帳本保存。聊天分頁跟著 bot 的名字走，不能在這裡改名；bot 的聊天也不能取消釘選。兩者都回原因。

**顏色。** 畫面用 `terminal.setViewerColors` 回報它真正畫的顏色，主機轉給後端的 `setDisplay`，程式問底色（OSC 10/11）時得到的就是它。顏色存在帳本裡，主機重啟後先設好才開任何終端。換主題時已開著的終端也立刻換；程式自己要不要重畫由它決定。

**關掉與重開。** 每個工作區記最近 10 個關掉的分頁，`session.tabs.reopenClosed` 在原資料夾開新終端，帶回名稱、顏色與釘選；原來的程式與畫面內容不會回來，代理分頁則接著原來那段會話開。快照的 `retiredTerminalSurfaces` 列出最近結束的終端：畫面自己開的分頁，要讀到這裡才會拿掉，光從清單消失不算。

**結束終端與移除工作區。** `terminal.list` 帶 `strays:true` 時也列出沒有分頁的孤兒終端，可用 `terminal.close` 結束。`vacate(工作區鍵 或 {repoId})` 結束那裡的全部終端與代理，並擋下新開的，直到呼叫 `release`；有一個停不掉就整個失敗、什麼都不刪。

**清畫面。** `terminal.clearBuffer` 直接寫到程式的 tty（`core/terminal/tty.mjs`），畫面與歷史都清掉，還沒送出的輸入留著。

**還沒做的。** 每個都要在 `unbuilt.mjs` 有一條；`tests/pane-actions.test.mjs` 會掃畫面源碼，出現沒登記的 `terminal.*`／`session.*` 就失敗。

**有沒有東西在跑。** `terminal.inspectProcess` 比對後端給的兩個行程：終端自己的程式，和目前佔著鍵盤的程式。同一個且還是原來的 shell 才算閒置；代理的窗格一律算在跑；後端沒給就不下結論（畫面會問）。只看得到前景：丟到背景的工作（`sleep 100 &`）看不到。後端不給行程開始時間與 tty，所以 `foregroundProcessEvidence` 是 `unverifiable`，只說明誰在何時看的是哪個終端；有沒有東西在跑寫在 `childProcessEvidence`。主機自己要收掉一個分頁前，用 `book.holdsWork({worktree, tabId})` 問同一件事（`core/terminal/running.mjs`）：`true`、`false`，或後端沒說時的 `null`。停在提示字元的 shell 不算；丟到背景的工作一樣看不到。

**聊天分頁。** `type:'agent-session'` 的分頁是一段會話的入口，不是終端，也不是席位；編號是 `agent-session:<sessionId>`（畫面自己這樣拼），排在終端分頁前面，跟著帳本保存。只有主機自己能放：`showChat({worktree, sessionId, title, agent, pinned})`，或 `createTerminal(params, {chat})` 讓聊天與它的終端在同一次更新裡出現；RPC 帶 `chat` 沒有作用。`hideChat` 與 `session.tabs.close` 只收掉入口，終端照跑；關終端會結束 CLI，聊天分頁留著。

**標題。** 使用者給的標題優先，其次是 `nameOf(工作區鍵)`（主機注入；資料夾工作區回它的名字，其他回 `null`），最後才是路徑末段。名字在輸出時才取，所以舊帳本裡的 `folder:<編號>` 也會變好；改名後呼叫 `renamed({worktree})` 通知正在看的畫面。

**已結束的終端。** 分頁還在、它的終端已經結束或後端不認得時，接上去的回答是 `error`，訊息固定為 `terminal_has_ended`。畫面據此說「終端機已結束」並給一顆關閉，不顯示錯誤框，也不再重試。

**When the backend restarts.** At host startup the book compares every workspace with one complete list of live terminals. If at least one recorded handle is live, only missing panes are removed. If none is live and the book still has panes, each gets a fresh plain shell in its saved directory (or the usual workspace directory if it disappeared). Tab and leaf IDs, split ratios, selection, group order, names and appearance stay. The old surface joins the same bounded retired list as a closed pane; the new handle, public terminal, pty and incarnation are published with a newer workspace version. No CLI, command, scrollback or foreground job is restored. The old CLI leaves its seat. Chat views are not terminals and need no repair.

**Interrupted startup.** The host records a recovery token for each affected pane in one transaction across workspaces before starting a shell. The shell carries that token and its workspace, parent and leaf labels. On retry, a still-pending pane adopts its labelled live shell instead of starting another. Retirement, the new mapping, the fitted layout and clearing the token commit together. If a launch fails, the host checks the inventory for a lost reply; a confirmed missing shell costs only that leaf. This assumes one host opens the book and the backend gives a complete, current inventory with intact labels. An unavailable inventory is not evidence that the shell failed. The all-missing test cannot distinguish a backend restart from the person exiting every last shell while the host was away.

**A chat replacing its terminal.** The book pairs the old tab with the terminal the chat opens beside it. A change of permission mode, opening the chat, taking messages again, and sending after the CLI ended all use that handoff. Only after the old panes close does the new tab take their current group slot, custom title, colour, pin and view mode. If another foreground program holds a pane, the old tab and its appearance stay; the new one keeps its own defaults. A plain shell restored at startup is not proof that the chat's CLI is running. Renewing an idle CLI stops it before starting the next copy; a screen exit report waits for the handoff. As before, the process check cannot see background-only jobs and only a positive work report keeps the old tab. The handoff between the chat binding, backend and book is not a single durable transaction.

**Waiting for macOS folder access.** For a terminal started by this host, including a split, five seconds without a printable character in a protected folder triggers a dim Chinese/English notice at the top of each subscribed screen. The deadline belongs to the launch, not the viewer. Only the home directory is resolved; the candidate is compared as a path, never enumerated or probed for the hint. Adopted terminals are not marked. This is a startup heuristic, not detection of the permission dialog: a slow shell looks the same, and typed echo counts as output. The notice travels in snapshot frames, never as terminal input or backend output. At the first printable batch, each screen showing the notice queues a regular reattach: detach, full reset, then backend history and repaint at the current size. The discarded batch is already in backend state. Existing output sequence and acknowledgement rules still apply; closing or disconnecting a view removes its timer.
