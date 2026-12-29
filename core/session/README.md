# 原生席位的聊天紀錄

**接線。** 對已驗證的使用者，以 `createSessions({db,driver,seatOf,sessionOf,describeSession,chatOf,clock,ids})` 開一份主機私有 SQLite（單一活動寫入者），再用 `registerSessionRpc(host,sessions)` 註冊。同步的 `seatOf(畫面會話 ID)` 回目前席位 ID 或 null；`sessionOf(席位 ID)` 回同一個畫面會話 ID 或 null，兩者須互逆。席位不可轉給別的會話；新席位可接續原會話。勿把 CLI session_id 當畫面 ID。`describeSession(id)` 由主機目錄回真實 `{workspaceId,agent}`，否則狀態訂閱略過該席，不捏造身份；歷史與送話不依賴這兩欄。時間為毫秒，`ids()` 須跨重啟產生新識別。

恢復映射後先 `sync()`；驅動器變更會自動同步，主機完成每次 `await driver.tick()`、改映射後也應 `sync()`（事件入帳不一定發通知）。關閉時停止新呼叫與 tick，等在途 tick 結束、最後同步，取消連線訂閱、`sessions.close()`，最後關 seat store。要開 bot 聊天，主機另須讓 `bots.chat.open` 回同一 sessionId，發布並啟用同 ID 的 `type:'agent-session'` 分頁；建 bot、Home、能力宣告與真分頁生命週期不在本層。

| 席位證據 | 顯示 |
|---|---|
| UserPromptSubmit（本人或已配對發件匣） | driver 拆貼上標籤後的 user 訊息、running 回合；房間引文原樣。房間 operationId＝dedupeKey，本層 clientMessageId＝clientOperationId；兩者用畫面自己的 submission key 消除回顯。 |
| 相符 Stop／延續 Stop | 有最後一句才寫 assistant；原回合 completed，補答另列；內部延續提示不是人的新訊息。StopFailure 中斷相符回合，不補寫回覆，另加一列 status 說是哪一種與 CLI 給的原因（見「回合沒做完」）。 |
| PermissionRequest／解除 | 工具名、要做的事（指令原樣；說明寫成一般文字；其他欄位逐行寫「欄位：內容」，不印 JSON）與按鈕（允許、本次會話都允許、拒絕、改到終端回答；「本次會話」只在 CLI 建議了加規則時才有）。按過的列寫所按的選項與本人；改到終端回答的列帶 `terminalTabId`（席位 ID），畫面據此給一顆切到那個分頁的按鈕；在終端答的寫「已在終端處理」，不說是准是拒；退出或失去席位則 cancelled，不稱准許。 |
| 非許可 blocked／解除；結束、終端消失或替換 | 狀態文字列／刪除通知；未獲 Stop 的 running 回合為 unverifiable，無結束時間，並加一列 status 說這一回合沒有做完。 |
| PreToolUse | `tool-call` 列，`running`，輸入為截過的結構。 |
| PostToolUse | 同列 `completed`；Bash 依序呈現 stdout、stderr（需要時以換行分隔），Read 取 file.content，其他或格式不符則顯示 JSON。沒有結果欄就不造輸出。 |
| PostToolUseFailure | 同列 `failed`，有 error 才顯示；明確中斷才加 `endedAs:interrupted`。 |
| SubagentStart／SubagentStop 與子代理自己的工具 | 一列子代理：名稱、類型、狀態、最後一次工具、結束時的回報（`helpers.mjs`）；實際模型取子代理自己的對話檔（平層子代理，或本會話 subagents/workflows 下的工作流代理）最後一個非合成的 assistant 模型，隨事件補上或更新，未知則不帶此欄位（不使用派工要求或主會話的模型）。 |
| 一般通知、無匹配／重複 hook | 不造工具、回覆或回合；只呈現驅動器的現況。working 僅 busy、permission 為真。 |

**工具列。** 同一席位及非空白 tool_use_id 決定 itemId；原 ID 不改寫、原樣放入 callId。提示先配同席／CLI／prompt_id 的回合，否則用進行中的回合，最後才用整串。agent_id 放在列的 agentId，不假造父代理。只有結束也能獨立成列；缺合法識別改用該事件編號、不放 callId，不猜兩個檔是否同一次呼叫。相符結束修訂原列，sequence 不變；重送不加版。回合結束、終端消失或換席仍無結果時，列改為 `failed + endedAs:unverifiable`，不宣稱工具真的失敗或成功；若補到有編號的真正結果，可再修訂。舊讀者可能只顯示「失敗」。

輸入、輸出各自入席位庫前限制 16 KiB／六層／每陣列 20 項／每字串 2,000 碼點，error 另限 4,096 碼點。截過的列標 shortened；輸出 head 是實際留下的原文前綴，byteLength 與 digest 對應完整原文，truncated 只表示顯示的輸出確有缺字。hook 截過的部分由 CLI 的對話檔補上（見下段），對話檔讀不到時維持截過的樣子；例如 stdout 已截掉時，後面的 stderr 不能假裝緊接在 head 裡。這不是脫敏機制。先前版本的 observed 事件不回補；漏了 hook 也不能憑空推導工具。首次顯示依收件先後；事後才抵達的獨立結果不倒插到已顯示的訊息前。

**CLI 自己的對話檔。** 只讀本視窗席位的那一個檔：路徑取自該席位的 hook 事件，檔名須等於該次對話的識別，不接受頁面給的路徑，不列資料夾，只開唯讀（`transcript.mjs`）。認不得的行跳過並計數，有跳過就在聊天裡用一句話說明數量與 CLI 版本。兩個用處：

- bot 的聊天：`said.mjs` 把回合中間說的話與工具全文合進同一份紀錄。hook 與對話檔誰先到不一定，兩邊互等最多 2 秒；等不到就照 hook 的內容顯示。列上只放前 16 KiB，記下在檔內的位置，`agentSession.item` 再回去讀整筆；檔案已不在時明確拒絕。
- 「已更改的檔案」：對話檔裡寫著成功的 Edit、Write、MultiEdit，把前後各行放在工具列的 `editPatch`（列上最多 16 KiB，截的時候刪除行與新增行各留開頭，標 `truncated` 並用 `added`、`removed` 寫真實總數；新檔標 `created`）。卡片由畫面從工具列算出，主機不另存；被拒絕或失敗的沒有 `editPatch`，指令改的檔無從得知。沒收到 PostToolUse 但有 `editPatch` 的列，回合結束時記為 completed。
- 專案分頁切到聊天：`native-chat.mjs` 的 `nativeChat.readSession`／`subscribe` 直接給畫面解好的對話，檔案有增加就補送。Claude 仍讀席位的檔；Codex 另經已登記專案的歷史查找，只讀未壓縮的 paginated 格式，其他格式明確拒絕。每頁最多 2,000 則、往回讀 64 MiB，單行超過 32 MiB 跳過並計數；圖片去除內嵌資料。已移除專案、改選資料夾或換檔時重查，失去權限即停送。這條路只讀聊天，不提供啟動、送話、狀態或接續終端。

**回合沒做完。** `ending.mjs` 是純函式，只看兩樣：hook 的 StopFailure／Interrupt／Stop，與那個事件指名的對話檔裡同一回合的錯誤行；不看終端畫面。`failureOf(payload,line)` 分成 `usage`（額度或速率上限、餘額用完）、`timeout`、`error`、`other`（CLI 沒說），`turnEnd(event,line)` 回 `normal`／`error`／`usage`／`timeout`／`stopped`／`cancelled`。重置時間只取對話檔裡的數字，不從句子猜；對話檔的那一行最多等 2 秒。狀態列帶 `seatStop:{kind,reason?,resetsAt?,held?}`，`held` 表示席位還停著，畫面給「重新收話」，按下呼叫 `agentSession.takeAgain({sessionId,itemId})`：CLI 還在就只解除停住，不在就經 `chatOf` 在原地重開並接續；不打字、不重送上一句，再按一次沒有作用。本人直接再說一句（聊天或終端）也會解除。席位因別的原因停住（沒有回報、終端開著畫面、對話換掉）時是同一種列，`kind` 為 `unconfirmed`／`screen`／`replaced`／`look`，不是一張蓋住輸入框的卡，也不算回合失敗。`subscribeStatus` 對停住的席位報 `idle`，額度另帶 `usageLimitStop:{resetsAt|null}`，其他帶 `turnOutcome:'failure'`，都不算 `attention`。

席位還停著的這件事也要讓左右兩欄看得到：會話層以 `stopOf(seatId)` 交出種類、重置時間與是否還停著，`core/agent` 把它寫進分頁的狀態（見 `core/agent/README.md`）。不經狀態流。

**`ending.mjs` 的輸入輸出（別的包可直接用；純函式，不拋錯、不讀檔、不改狀態）。**

- `errorLine(record) → line | null`。`record` 是 CLI 對話檔的一行（已 `JSON.parse`）。只認 `type:"assistant"` 且 `isApiErrorMessage:true`，其他回 `null`。`line` 是 `{error, apiError, text, spent?:true, resetsAt?}`：前三個是字串或 `null`，`resetsAt` 是毫秒，只在 CLI 自己給了數字時才有。
- `failureOf(payload, line = null) → {kind, reason, resetsAt?}`。`payload` 是 `StopFailure` hook 的內容（用到 `error`、`last_assistant_message`、`error_details`，都可缺）。`kind` 是 `'usage' | 'timeout' | 'error' | 'other'`；`reason` 是 CLI 原話（最多 2000 字）或 `null`；`resetsAt`（毫秒）只在 `usage` 而且 `line` 有時才帶。
- `turnEnd(event, line = null) → 'normal' | 'error' | 'usage' | 'timeout' | 'stopped' | 'cancelled' | null`。`event` 是席位驅動器 `eventsAfter()` 的一筆，只用 `{name, payload}`。`Stop` → `normal`；`StopFailure` → 同 `failureOf` 的 `kind`，其中 `other` 併入 `error`；`Interrupt` → 本人按停（`source` 缺或 `user`，且 `reason` 缺或 `stop`）是 `stopped`，其餘是 `cancelled`；其他事件或沒有事件回 `null`，表示這件事不結束任何回合。
- 沒給 `line` 也能用，只是少了重置時間，有些逾時會認不出來。hook 可能比對話檔那一行早到（本層最多等兩秒）。CLI 直接消失時沒有這些事件，要看席位的 `terminal_gone`／`ended`。

**「重新收話」（`takeAgain`）。** 永遠不送任何話：上一句不重送；還排著的卡留著、照舊暫停，要送得按佇列上的「繼續」。群組排給這個席位、還沒打進去的話則退回。按下去先用 `driver.holdsCli` 看 CLI 還在不在那個終端：在，或分不出來，就只解除停住；不在就重開並接續原對話，新分頁開在舊分頁旁邊，再收掉舊分頁。舊分頁裡（含分割出來的窗格）有本人的程式佔著鍵盤時不收，那一列帶 `oldTabKept` 說明原因。沒有人按過而對話換到新席位（終端後端重開過）時，失敗的那一列把按鈕帶過去：新席位本來就收話，按下去只是記下本人處理過了。

**圖片與檔案。** `attachments.mjs` 收 `clipboard.*` 與 `agentSessionAttachment.*` 的上傳，存到狀態夾的 `agent-session-attachments/`。送出時 bot 的聊天在訊息前加 `@"路徑"`，這是 CLI 原生的引用寫法，原句會原樣回報，所以收據對得上。只交出本主機自己收下的檔。

**聊天能力。** `abilities.mjs` 只列已安裝的 CLI 並只宣稱做得到的事；主機不能從畫面新建這種會話，`createSupport` 回不支援並附原因，兩個沒有來源的訂閱明確拒絕。

**CLI 不在了的會話。** 選用的 `chatOf(id)` 回 `{live(),reopen()}`（新分頁開在舊分頁旁邊，開好後收掉 CLI 已結束的舊分頁；舊分頁裡有本人的程式就留著），表示這個會話的 CLI 可以由主機重開（bot 自己的聊天）；其他會話回 null，維持原樣：沒有席位就拒絕讀寫、訂閱收到 end。可重開的會話在席位沒了之後照樣能讀、訂閱不中斷，未完的回合記為 unverifiable。這時送話：先驗 fence 與內容，再 `reopen()`，同一個操作只入列一次；重開期間同一操作再來，等同一次重開並拿到同一張回條。重開失敗回 `agent_session_owner_restart_failed`，什麼都不留，可用原文再送。主機讓新的 CLI 接續原來的對話；`SessionStart` 說它是新開的（`startup`、`clear`）而上面已有回合時，加一列 status 說明 CLI 不記得先前內容，接續成功不加任何列。因為換許可模式而重開時，主機呼叫 `renewed({sessionId,seatId,mode})`，加一列 status 寫明改成哪個模式，每個席位只寫一次。舊席位上還沒有結果的訊息，由舊席位的發件匣補上結果。

**讀寫。** 資料庫世代不隨 CLI 重開；每會話的變更序號遞增，列以首次位置排序、修訂不移位。保留最近 512 次變更供游標追補，不刪歷史列。無游標送 snapshot；有效游標送 batch（可為空），過舊、超前或跨世代以 reset＋尾頁重建。fence 是正整數，會話綁定、主機重開及 CLI SessionStart 時更新。send 先驗指紋、重放固定回條，再驗席位與 fence；跨庫先記意圖，只用驅動器排純文字，不確定不補送。sending/sent → pending（字進了終端，還沒有人說收到），CLI 回報收到同一句 → accepted（沒有 hook 的席位以終端 turn 為準），failed/cancelled → rejected（從聊天頁送的附 `rejection:{kind:'notDelivered'}`，畫面寫「沒有送達，請再送一次」），unknown 保留。寫進終端的那一刻就在聊天留下那一列，回報收到時併入它的回合。停止、回答許可、回答提問、變更許可模式各走 `answers.mjs`；變更模型、技能一律正式拒絕並說原因。從聊天送的斜線指令沒有回合可對，那句話與一列說明留在聊天裡。options 僅顯示已知模型；modelCatalog 回 unknown。

**排隊。** CLI 還沒空時說的話是一張卡（`queue.mjs`）：留在席位的 outbox，不進終端，隨每個頁與 frame 的 `queuedMessages`、`queuePause`、`nextQueuedMessageId` 整份送出，可改（`queuedMessageUpdate`，先比對改之前的指紋）、可刪（`queuedMessageDelete`），主機重開仍在。有人正在改時（`queuedMessageEditHold`，兩分鐘不續就失效）那一則和後面的都不送。上一回合正常結束才送下一則；不是的話就暫停並說明原因。暫停與原因寫在席位的 `pause` 欄位，不從當下的 `fault` 推：有卡落在停住或已結束的席位上（先停住才說的話、主機重開時發現打字被打斷，都算）就寫下來，之後只有本人按「繼續」、或把卡刪光才解除。回合怎麼結束只由 `ending.mjs` 的 `turnEnd` 判斷（`error`／`usage`／`timeout`／`stopped`／`cancelled`）；它說不了的另有 `ended`（CLI 不在了）、`restarted`（已在新席位重開）、`not_sent`（沒打進終端）、`unconfirmed`（打了但沒有回報）、`terminal`（終端要先看一眼）。`queuedMessagesResume` 是本人按的「繼續」：先做和「重新收話」同一件事，CLI 不在就重開並接續原對話，成功才把第一張卡原字送出；重開失敗就一則都不送，回拒絕原因。暫停之後才說的話排在後面；佇列空了暫停就解除。

每張卡的 `state` 由主機說：`waiting` 還在排，`sending` 主機正在把它打進終端（還是卡，改不了也刪不掉；打完才成為聊天裡的一句，沒打進去就成為「沒送到」的那句）。`queuePause` 除了 `reason` 還有兩個欄位。`restarting`：按了「繼續」而主機正在重開 CLI，從動手重開說到第一張卡開始打字；途中席位又停住、結束、CLI 已經在忙（本人先在終端打了話）、在終端裡等人回答，或本人正在改第一張卡，就不再說。最多說 30 秒：到時 CLI 還沒回報過啟動，就改在聊天裡留一列（`presentation:'cli-start-unreported'`，帶 `terminalTabId`）請本人到終端看，直到它回報、停住或結束；暫停在按「繼續」時已經解除，所以這時不再說暫停，CLI 一準備好就照順序送。這些只在記憶體裡，不影響什麼時候送；主機重開後不再說。`cliGone`：CLI 現在沒有在跑，`reason` 照舊留著；只有「繼續」真的能重開的席位才說，看法見 `core/seat/README.md` 的 `cliLeft`。

佇列跟著聊天，不跟著席位：換新席位時（`driver.carry`）還沒打進終端的卡帶過去，維持暫停；CLI 不在的期間卡仍看得到、改得了、刪得掉。只要沒打進終端就是卡：送出當下看似閒著、真要打字時終端說還在忙的，驅動器看完那一眼就把它變成卡，之前最多半秒兩邊都看不到它。

**再次傳送。** 沒送到或無法確認的那句，本人按了才再送。那一份的編號由原句編號加次序組成（`…:again:0`，`agent-session-sent-again.ts`），所以連按幾次都是同一份；原句的回條帶 `sentAgain:{copy,out}`，`out` 表示那一份在排隊或已送出，畫面據此收掉按鈕。本人把那張卡刪掉，才可以再按出下一份。

**以 `/` 開頭的話。** 送出與改卡時主機自己也擋：只收一般訊息與剛好是 `/clear` 的那一句。判斷式與畫面用同一份（`desktop/src/shared/agent-session/view/structured-agent-session-typed-line.ts`），席位把哪一句當成 CLI 指令來結帳也問它，所以路徑開頭的話不會被當成指令。

**打 `/` 的清單。** `agentSession.commands` 與 `subscribe` 的第一個 frame 都只列送得了的：`/clear`。畫面先讀 history 再帶游標訂閱，所以第一個 frame 是 batch 時也要帶；少了它，畫面會以為主機沒說，改去掃技能。

**已知限制。** 標了無法確認之後 CLI 才回報收到，而且中間沒有回報過別的話，就併回原來那一列改成送到了；中間已有別的話時不猜，兩列都留著。併回之後佇列仍暫停，等本人按「繼續」，不論那些卡是在標無法確認之前還是之後說的。「繼續」進行到一半又冒出新的暫停原因時不一併解除，回 `{resumed:false,pausedAgain:true}`，要再按一次（本來就沒有暫停時只回 `{resumed:false}`）；席位在這中間換掉（CLI 重開）時分不出來，照本人這次按的解除。主機啟動不了的席位（群組成員）CLI 走了之後，卡仍可改可刪，但「繼續」會被拒絕。主機在字已進終端、CLI 還沒回報時重開，先讀完離線期間的回報，仍沒有就標無法確認，不重送。群組排給成員的話不是本人的佇列，不變成卡片也不暫停。

**許可卡的字。** `detail` 是整份請求，改檔案的工具把欄位寫成「原本」「改成」「內容」「全部取代」。這幾種工具另有 `preview`：卡片收合時整段顯示的幾行（檔名與所在資料夾、每段文字的開頭），截短的那行自己說後面還有多少字。

**`options` 另帶的。** `runs` 是 CLI 正在用的模型與力度（`core/agent/runs.mjs`）。回合中改了許可模式時 `permissionModeWaits` 為 true，`runningPermissionMode` 仍是現用的那個，直到 CLI 在回合結束後重開。頁面在每回合起訖、換過選項、席位重開（fence 變）時重讀。放在這裡而不放狀態流：主機沒有宣告 `agent-session.status-feed.v1`，頁面不訂閱它；宣告了，左欄會把同一個席位算兩次。

**未提供。** 只註冊上述讀寫、item、subscribeStatus、五項回答（`respondToApproval`、`respondToQuestion`、`cancel`、`setOption`、`takeAgain`）、排隊的四項、`commands`、一項拒絕（`setTargetSelection`），以及三個固定答案：hold 回 `{held:true}`、release 回 `{released:true}`（原主機也不因此做事），handoffStatus 對認得的會話回 owner `native`、idle，不認得就拒絕。排隊的換序與整批送出、搜尋、重繞、命名、睡眠、重啟、用量、工具等皆未註冊，對應控制不可用；主機須自己處理未知方法（此基準預設 unary 回 null）。不宣告未實作的能力、不讀本視窗席位以外的對話檔、不替本人決定許可。未記入 hook 表的短暫終端狀態，停機期間無法還原；只補可證明的事件及現在。只驗證了供應的畫面資料函式與假終端，沒有驗證實際按鈕、傳輸框大小或 macOS。
