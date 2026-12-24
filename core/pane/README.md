# 主機端終端窗格

畫面 → 主機 RPC → 此層 → `terminals`。視窗擁有訂閱，不擁有終端的生命週期：關視窗只放手；明確關終端或分頁才結束程式。

| 檔案 | 責任 |
| --- | --- |
| `frames.mjs` | 16 位元組檔頭、操作碼與 JSON 框；拒絕不完整或無法精確計數的序號。 |
| `streams.mjs` | 一條連線一個多工器。先回訂閱與空快照，再把重畫當輸出；UTF-8 跨批解碼，輸出序號計 UTF-16 碼元。 |
| `tabs.mjs` | SQLite 持久保存每個工作區的分頁、選取、版面與後端對應；開啟時和後端清單對帳。 |
| `layout.mjs` | 一個分頁的分割樹：切開一片葉子、剪掉已關的、讓版面剛好對上現有的窗格。純函數。 |
| `rpc.mjs` | 登記分頁及終端方法、兩種分頁訂閱、多工訂閱。一次性輸入不依賴已有的串流。 |
| `echo-terminals.mjs` | 記憶體回聲裝置。打字、換行、退格、改尺寸都不執行命令；重接會補目前這行。 |

**接線。** 用同一個 `terminals = createEchoTerminals()` 呼叫 `tabs = await openTabBook({path, terminals, resolveCwd})` 與 `registerPaneRpc(host, {tabs, terminals})`。由主機傳入狀態目錄內的資料庫路徑；測試可用 `:memory:`。主機停止時先中止訂閱，再 `tabs.close()`。換真後端只要替換該物件：實作 create、list、inspect、kill、attach；attach 的結果提供 onData、onClose、write、writeAutomatic、resize、consumed、detach。後端要保留註冊 onData 前的初始重畫；放手不得殺程式，list 必須是完整清單而非分頁。可注入 `ids()`、`clock()` 重現識別與版本。

**能力與邊界。** 只協商 `ackOutput:1`。畫面 Ack 的 bytes 是已畫輸出內容的位元組增量，不是輸出序號；本層按完整框換算回後端原始位元組。不支援輸入回執、暫停、節奏、來源範圍 Ack、遠端觀看或視窗認領。預設單分頁群，不接受畫面給的啟動命令。不代填程序證據、不宣稱已套用檢視器色彩。回聲裝置不跨主機行程保存，沒有完整歷史；空快照後重畫及真機畫面是否會閃，要用實際桌面和後端驗收。

**代理分頁。** `openTabBook({…, agents})` 帶了 `core/agent/service.mjs` 的 `openAgents(…)` 時，`createTerminal` 接受 `agent`（可同時帶相同的 `launchAgent` 與 `agentPrompt`），指令由主機組；沒帶 `agents` 時照舊拒絕。一個代理分頁就是一個席位，席位編號是 `parentTabId`。分頁輸出多 `launchAgent`，席位狀態有對應的詞時多 `agentStatus`（換算在 `core/agent/status.mjs`）。席位的樣子變了，所屬工作區的版本加一並發一次 `updated`；沒變不發。關分頁先結束終端，再由驅動器自己看見終端已結束、收掉席位；發件匣裡還沒送的標為取消。主機重啟時先對帳分頁，再把分頁對回席位；已沒有分頁的席位只留歷史，不再查看。收尾順序：先 `tabs.close()`，再 `agents.close()`。信任資料夾與許可的視窗都由使用者在終端裡回答，這裡只標狀態。

**分割。** `terminal.split {terminal, direction}` 在同一個分頁裡多開一個一般 shell：同 `parentTabId`、新 `leafId`；`vertical` 在右、`horizontal`（預設）在下。從來源終端目前的資料夾開始，後端說不出來就用它當初的資料夾。代理分頁裡分割出來的也是 shell，席位只跟著代理自己那一格。同一分頁的窗格共用一份版面，樹上的葉子永遠剛好是現有的窗格；畫面送來漏了某一格的舊版面時，保留主機的樹。`session.tabs.close` 帶分頁編號關整個分頁，帶列編號（`分頁::葉`）或 `leafId` 只關一格。正在關的窗格從那一刻起不出現在任何回答裡，否則畫面會把它畫回來；後端結束不了它時才放回去。關掉的窗格另列在 `retiredTerminalSurfaces`（每個工作區留最近 64 個）：畫面把只是沒出現的窗格當成弄丟的，會自己補回一個死分頁，看到這份名單才放手。

**分頁群。** 主機一個工作區只有一個分頁群。畫面在還沒有任何群時會自己造一個（編號由工作區鍵值算出），之後可能一直沿用，並在 `createTerminal` 的 `targetGroupId` 帶上它。主機不採用它的編號，也不因此拒絕：分頁放進主機自己的群，回答與快照照實寫主機的編號，畫面再把分頁擺進它自己的群。

**有沒有東西在跑。** `terminal.inspectProcess` 比對後端給的兩個行程：終端自己的程式，和目前佔著鍵盤的程式。同一個且還是原來的 shell 才算閒置；代理的窗格一律算在跑；後端沒給就不下結論（畫面會問）。只看得到前景：丟到背景的工作（`sleep 100 &`）看不到。後端不給行程開始時間與 tty，所以 `foregroundProcessEvidence` 是 `unverifiable`，只說明誰在何時看的是哪個終端；有沒有東西在跑寫在 `childProcessEvidence`。

**聊天分頁。** `type:'agent-session'` 的分頁是一段會話的入口，不是終端，也不是席位；編號是 `agent-session:<sessionId>`（畫面自己這樣拼），排在終端分頁前面，跟著帳本保存。只有主機自己能放：`showChat({worktree, sessionId, title, agent, pinned})`，或 `createTerminal(params, {chat})` 讓聊天與它的終端在同一次更新裡出現；RPC 帶 `chat` 沒有作用。`hideChat` 與 `session.tabs.close` 只收掉入口，終端照跑；關終端會結束 CLI，聊天分頁留著。

**標題。** 使用者給的標題優先，其次是 `nameOf(工作區鍵)`（主機注入；資料夾工作區回它的名字，其他回 `null`），最後才是路徑末段。名字在輸出時才取，所以舊帳本裡的 `folder:<編號>` 也會變好；改名後呼叫 `renamed({worktree})` 通知正在看的畫面。
