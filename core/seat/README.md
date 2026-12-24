# 席位發件匣

本人排給原生 CLI 的話先入帳；驅動器只對已綁定的席位送出，不執行 CLI、不猜終端畫面、不代答許可：許可與提問只在本人按下卡片後，經 hook 等著的答案檔回給 CLI（`asks.mjs`）。

- **收件**：`writeHookSettings({dir, spool, seat})` 在專用私有目錄產生單次啟動用的設定及無輸出的 sh 腳本，內用目前 Node 執行檔封裝原始 stdin。席位由 `MURCOTT_SEAT` 指定（省略 seat 時，啟動端必須補上），`MURCOTT_HOOK_SPOOL` 指向專用收件夾。腳本失敗也回 0；半成品不讀。事件先入帳再移到 `done/`，壞檔隔離到 `bad/`，警告由 tick 回傳。
- **帳本**：`openSeatStore(path)` 開啟呼叫端指定的 SQLite 檔（測試可用 `:memory:`）。每席依入帳順序送，同一席同一去重鍵不可改配別句。資料及封存含對話明文，應放在本人專用的 700 目錄並自行訂留存期限。
- **驅動**：主機把 `core/terminal/herdr.mjs` 的 `open(...)` 後端、store 與 spool 傳給 `createSeatDriver`。啟動端只在本人啟動該席時使用產生的 `--settings` 與 env，將後端給的既有 handle 用 `addSeat({id,handle,hooks})` 綁定。主機依自己的節奏呼叫 `tick()`；每個資料庫／收件夾只可有一個活動驅動器，每個實體終端只綁一席。結束前等 tick 完成，再 `store.close()`。

**席位狀態**（畫面狀態不等於可送）：

| 狀態 | 何時顯示／何時離開 |
| --- | --- |
| `unknown` | 剛綁定、無足夠證據或剛解除故障；下次有可靠觀測再判。 |
| `starting` | 終端活著、有掛 hook，但尚未收到啟動事件；遇到阻擋或收到事件就改判。 |
| `idle` | 活著的席位收到啟動或相符的回合結束事件；無 hook 時須有閒置與有效回合計數。送下一句仍須終端明確閒置；後端在回合失敗後一直說 `error`（CLI 其實停在提示字元），這時只有 hook 已說閒著、或本人按過重新收話／繼續，才當成閒置。上一句無法確認時也照這樣放行：後端的 `error` 會一直留到下一個回合開始，所以還是 `error` 就表示沒有新的回合在跑，而且本人是看過終端才按的。**要真機驗**：後端在新回合開始時會離開 `error`。 |
| `busy` | 已送、本人輸入、延續回合、或終端顯示正在工作；結束時重判。已收到本句提交的回合可以跑很久。 |
| `blocked` | 活著的終端顯示 blocked、沒有等許可事件（如信任或登入）；只觀察、不送字、不按鍵。解除後依事件重判。此時離開程式則 ended；在途句子列 unknown，隊中句子保留。 |
| `permission` | 收到本輪 PermissionRequest 或既有許可通知；等本人按卡片，或在終端自己答。hook 最多等 3600 秒，逾時、主機不在或收到空答案檔時交回終端；`ExitPlanMode` 不等。看見 blocked 後，首次明確非阻擋狀態即回 busy；如果輪詢漏掉 blocked，下一次獨立的 working 觀測也可解除。缺狀態或未見轉換的舊 idle 不足以解除。相符的回合結束也清除許可。 |
| `stuck` | 發送結果不確定、拒送、回合出錯、非 blocked 的終端消失等故障；本人 resume 只解除暫停，不補送。 |
| `ended` | SessionEnd 或一般阻擋中終端已離開；不再送。若結束時已有發送故障，先呈現 stuck，resume 後才顯示 ended。新的 SessionStart 才重新開始。 |

**席位快照**：`seat.list` 每筆和 `store.seat(id)` 同形：`id, handle, hooks, state, hookState, sessionId, promptId, fault, updatedAt, stateSince, transcriptPath, cwd, model, prompt, lastMessage, permission, subagents`。handle 是綁定時的原物件；時間是注入時鐘的毫秒數。stateSince 只在狀態改變時更新，新綁定用建立時間；舊庫不知道的起始時間留 null。路徑、目錄與模型取最近同工作階段事件實際提供的值，不讀取這些路徑。prompt 不被以 `<task-notification>` 開頭的內部提示覆蓋。lastMessage 是最近相符 Stop 的回覆，本人手打也算。沒有值的純量顯示 null；許可請求有工具時顯示 `{tool,input}`，input 是供閱讀的 JSON 字串，過長時最多 4096 個 Unicode 字元（含末尾「…」），截斷後不是可執行的 JSON。子代理清單 `[{id,agentType,startedAt}]` 沒有成員時是空陣列，SessionEnd 或 ended 時清空。現有 SQLite 檔自動補欄，不必重建。

**回合證據**：只有發件匣的原句和 UserPromptSubmit 內容相符、同 session 與 prompt_id 的 Stop 才算答覆。短句去空白須全同；長句至少 96 個字元且一方完整吻合另一方前段。SubagentStop 只移除對應的 agent_id，不會結束父回合；沒有對應開始的結束事件（含空類型）只入事件帳，不變更席位或句子。工具 hook 不據此送字或解除許可。

**工具觀察。** 同一 CLI 工作階段的 PreToolUse、PostToolUse、PostToolUseFailure 分別記為 `tool_start`、`tool_end`、`tool_failed`。別的／已結束的階段仍記 `inactive_session`。這三種事件不更新席位（含目錄、模型、時間）、不配對發件匣；提交後僅發 `{type:'event',seatId}` 通知。hook 腳本仍只寫原封包，沒有輸出，永遠回 0，不允許、拒絕或改寫呼叫。已在執行的 CLI 是否重新載入設定取決於它自身。

**入庫界線。** 只保存工具名稱與識別、會話／回合／子代理識別、時長、中斷、錯誤、輸入與結果，以及原驅動器認得的路徑、目錄、模型。輸入和結果各自以 UTF-8 的 JSON 計算，上限 16 KiB。每串最多 2,000 個 Unicode 碼點（含末尾「…」）；陣列取前 20 項、最多六層容器，再深的容器用 null。以最長字串優先減半；若光鍵與結構就會超額，保留可容納的前綴欄位。錯誤另限 4,096 碼點。事件的 `_truncated` 按欄標記，不改動工具自帶的同名欄位。需要時只另記輸出原文的 UTF-8 長度、SHA-256 及可顯示前綴長度，不再存一份全文。舊九種事件的入庫格式不變。以上是截短而非隱私遮蔽：開頭、路徑與錯誤仍可能含敏感資訊；原封包照舊移到私有 done/，未新增副本或清理政策。

**補充回覆**：第一段保留在 `reply`。若接著是同席、同工作階段的內部提示，以該新回合的 prompt_id 接回 Stop，依序追加 `followUps: [{at,text}]` 並發出同一筆 outbox 的變更通知。本人輸入、新發送、階段結束／故障都切斷歸屬，重新啟動也不猜前一條鏈；已入帳的補充仍在。新句只排隊不會切斷鏈。某輪曾開始子代理，即使子代理先結束，該輪 Stop 後仍暫緩送下一句 `limits.settleMs`（預設 3000）；窗內開始的延續回合結束後重新計時。這是發送門檻而非新的席位狀態；既無子代理也無延續的普通回合不延遲。

**每句下落**：`queued` 排隊（僅此時可取消）；`sending` 已先落帳、正在送；`sent` 有終端回合編號、尚待結束證據；`answered` 已對回回覆（無 hook 時是 null）；`cancelled` 未送即取消；`failed` 已證實拒送或該回合失敗；`unknown` 無法確定送達或結果。重啟不補送。故障後 `resume(seatId)` 只解除暫停，不重排舊句；上一句始終沒有回報時不再等那個回報，但仍要終端自己說閒置才送下一句。`pause` 是本人從聊天排的話停著的原因（來源不是聊天的不受影響），回合怎麼結束由 `core/session/ending.mjs` 的 `turnEnd` 說；`takeAgain(id)` 解除停住但不解除 `pause`；`setAside(id)` 用在終端結束或要換掉時：聊天的話留下並暫停，其他的取消；`carry(舊,新)` 把聊天的話移到接手的席位；`event_timeout` 等之後才來的回報，中間沒有別的提交時補記到原句並解除停住；`edit`、`hold` 改與保留還在排隊的一句。從聊天送、重啟時仍未回報收到的 `sent` 轉為 `unknown`。逾時只管「等 CLI 收下」：預設從送出起五分鐘。等人或等許可時不判逾時；已收到提交或無 hook 且終端仍忙時也不封頂，主機可傳入 `limits.eventTimeoutMs`。

**主機接點**：`registerSeatRpc(host,driver)` 供已驗證的本人連線使用；list、outbox({seatId})、enqueue({seatId,body,origin,dedupeKey})、cancel({id})、resume({seatId}) 均有 `seat.` 前綴。訂閱 `seat.events` 收變更通知後重讀，連線關閉時執行取消函式。

**界線**：終端貼上與 SQLite 無法組成同一交易；本人同時輸入完全相同文字時，單靠內容也無法辨別作者。無 hook 僅認終端閒置且計數比送出回條多一，跳號列下落不明。檔名提供本機觀測順序，不證明 CLI 內部因果；遺漏 hook 可能停等或逾期。同一使用者帳號的其他程式不受此機制隔離。互動 CLI、既有 hook 並用與真實許可流程仍待實機驗證。

**CLI 還在不在（`holdsCli(id)`）。** 停住的席位，每輪檢查不看它的終端，所以 CLI 被殺掉又沒送 `SessionEnd` 時沒人知道。這個方法當場看：終端給的前景行程，加上 `ps` 的行程編號與名稱（不取參數）。回 `true`、`false`，或分不出來的 `null`；確定不在就把席位記成 `terminal_gone`。

**只看一眼（`cliLeft(id)`）。** 有卡在等而暫停的席位，驅動器每兩秒用同樣的辦法看一次 CLI 還在不在，結果留在記憶體，變了就發席位變更通知，讓聊天說得出「CLI 現在沒有在跑」。它不改席位的狀態與故障，也沒有一輪會等它，所以不影響什麼時候送。CLI 還沒回報過啟動的席位不看，免得把正在啟動說成不在。
