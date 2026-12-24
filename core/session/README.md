# 原生席位的聊天紀錄

**接線。** 對已驗證的使用者，以 `createSessions({db,driver,seatOf,sessionOf,describeSession,clock,ids})` 開一份主機私有 SQLite（單一活動寫入者），再用 `registerSessionRpc(host,sessions)` 註冊。同步的 `seatOf(畫面會話 ID)` 回目前席位 ID 或 null；`sessionOf(席位 ID)` 回同一個畫面會話 ID 或 null，兩者須互逆。席位不可轉給別的會話；新席位可接續原會話。勿把 CLI session_id 當畫面 ID。`describeSession(id)` 由主機目錄回真實 `{workspaceId,agent}`，否則狀態訂閱略過該席，不捏造身份；歷史與送話不依賴這兩欄。時間為毫秒，`ids()` 須跨重啟產生新識別。

恢復映射後先 `sync()`；驅動器變更會自動同步，主機完成每次 `await driver.tick()`、改映射後也應 `sync()`（事件入帳不一定發通知）。關閉時停止新呼叫與 tick，等在途 tick 結束、最後同步，取消連線訂閱、`sessions.close()`，最後關 seat store。要開 bot 聊天，主機另須讓 `bots.chat.open` 回同一 sessionId，發布並啟用同 ID 的 `type:'agent-session'` 分頁；建 bot、Home、能力宣告與真分頁生命週期不在本層。

| 席位證據 | 顯示 |
|---|---|
| UserPromptSubmit（本人或已配對發件匣） | driver 拆貼上標籤後的 user 訊息、running 回合；房間引文原樣。房間 operationId＝dedupeKey，本層 clientMessageId＝clientOperationId；兩者用畫面自己的 submission key 消除回顯。 |
| 相符 Stop／延續 Stop | 有最後一句才寫 assistant；原回合 completed，補答另列；內部延續提示不是人的新訊息。StopFailure 中斷相符回合，不補寫回覆。 |
| PermissionRequest／解除 | 工具名、最多 4096 字元參數摘要、空選項，請本人到終端。離開等待後 resolved，不知選項與回答者，兩欄皆 null；退出或失去席位則 cancelled，不稱准許。 |
| 非許可 blocked／解除；結束、終端消失或替換 | 狀態文字列／刪除通知；未獲 Stop 的 running 回合為 unverifiable，無結束時間。 |
| 子代理、一般通知、無匹配／重複 hook | 不造工具、回覆或回合；只呈現驅動器的現況。working 僅 busy、permission 為真。 |

**讀寫。** 資料庫世代不隨 CLI 重開；每會話的變更序號遞增，列以首次位置排序、修訂不移位。保留最近 512 次變更供游標追補，不刪歷史列。無游標送 snapshot；有效游標送 batch（可為空），過舊、超前或跨世代以 reset＋尾頁重建。fence 是正整數，會話綁定、主機重開及 CLI SessionStart 時更新。send 先驗指紋、重放固定回條，再驗 fence；跨庫先記意圖，只用驅動器排純文字，不確定不補送。queued/sending → pending，取得終端 turn → accepted，failed/cancelled → rejected，unknown 保留。停止、代答、變更選項或模型一律正式拒絕。options 僅顯示已知模型；modelCatalog 回 unknown。

**未提供。** 只註冊上述讀寫、subscribeStatus 與五項拒絕。hold/release、排隊編輯、搜尋、指令、單列、重繞、命名、睡眠、重啟、用量、工具等皆未註冊，對應控制不可用；主機須自己處理未知方法（此基準預設 unary 回 null）。不宣告未實作的能力、不讀私人紀錄、不代按許可。未記入 hook 表的短暫終端狀態，停機期間無法還原；只補可證明的事件及現在。只驗證了供應的畫面資料函式與假終端，沒有驗證實際按鈕、傳輸框大小或 macOS。
