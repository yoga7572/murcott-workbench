# 本機房間服務

房間保存「誰說了什麼」，席位驅動器負責「何時真的送到終端」。房間不建立程序、不連網，也不讀寫家目錄。每個資料庫由一個主機服務持有。

**接起來。** 呼叫 `createRoomService({ lib, db, roster, seats, homes, emit, clock, ids })`；`db` 是房間 SQLite 檔或 `:memory:`。等 `service.ready` 完成啟動補送，再用 `registerRoomRpc(host, service)` 註冊；席位恢復可用時呼叫 `await service.pump()`，結束時 `await service.close()`。時間來自 `clock() → 毫秒`；`ids() → 字串` 必須跨重啟唯一。只把這組 RPC 掛在已驗證的本人介面；基準 host 不傳呼叫者身分，不可把這條連線共用給 bot。

| 接點 | 主機需提供 |
| --- | --- |
| `roster.list()` | 本機成員清單，每筆有 `id, name, hostId:'local', agent`；可帶 `avatar, avatarColor, avatarOutfit, paused`。姓名用來點名，外觀與代理種類保存在回合上。 |
| `homes.create({groupId,name})` | 回傳 `{folder,folderWorkspaceId}`。房間只保留這兩個值；目錄的配置、清理及開頁籤由主機負責。 |
| `seats` | `ensure({groupId,botId,sessionId})` 回席位 ID 或 null；`enqueue(seatId,正文,{origin,dedupeKey})` 須持久去重，相同鍵回同一 `{id}`。origin 含 `kind:'room',groupId,messageId,botId` 與可選的 `threadId`。 |
| `emit(event)` | 將 `{type:'botsChanged',kinds:['groups'],groupIds?:[id]}` 送至畫面以重新讀取。 |

**回報與停止。** `seats.subscribe(listener)` 回取消訂閱函式。已接受不表示已送進 CLI；`cancel(outboxId)` 必須是僅限尚未送出的條件取消，已送只能不動作。驅動器按回合順序重播 `{type,outboxId,dedupeKey,…}`：reply 帶 `first,text`，failed／unknown 帶 reason，cancelled 無正文。等 listener 的 Promise 完成才確認回報，但不可在 enqueue／cancel 內等待同一房間的 listener。首答記回原回合；補答另存同串成員貼文，附已完成的顯示列，不會再次派工。停止後到達的首答保留為已送工作的結果，晚到的補答獨立標為報告，不恢復舊請求。未收到第一句的補答需稍後重播。協定沒有事件 ID 時，同回合同文補答只能視為重播；若確實是兩則，附不同的穩定 `eventId`。

**沿用與差異。** 產生的函式庫提供 SQLite/store、資料形狀、點名與未讀上下文、停止線及回覆區間讀取；房間維護、席位交接、訂閱復原和 11 個 RPC 是重寫的。錄取回合與綁定收據之間中斷時以原鍵補交。最近 40 則按成員 session 算上下文；成功送入發件匣是可觀察的讀取界線，不是模型確實讀過的證明。外掛附件庫、跨機成員、bot 互相派工、原生 journal、插話控制與開籤不在這一層；`followUps` 只保存，`turnRows` 回空。長回覆的頁面預覽有上限，尚無逐步內容可展開。沒有真桌面或真席位的驗證，不能以替身測試代替。

### 房間成員的原生 CLI 分頁

`seatOf(sessionId)` 回成員這個 session 目前的席位 ID，`sessionOf(seatId)` 反過來查；兩者唯讀、同步，供會話層讀成員的紀錄。只說現在的對應：換過的舊席位、不認得的 ID，以及一個 session 對到兩個席位時，都回 `null`。

主機以 `createRoomSeats({db,driver,roster,placeOf,openSeat,clock})` 取代空席位，再把結果傳給房間。由可信任的主機把 `placeOf(groupId)` 解析為該房間仍存在的工作區 ID；沒有就回 `null`，不退回其他目錄。`openSeat({workspace,agent,title,botId,after})`（`after` 是這位成員的前一個席位，沒有就是 null）在該工作區開對應 CLI，以新 ID 綁定驅動器後回傳該字串；沒安裝／不支援要丟出含 `agent_not_installed`／`agent_not_supported` 的錯誤。不要把聊天正文、標題當成命令。卡在信任或許可視窗只等本人，不送字也不另開。

等 `service.ready` 後呼叫 `await seats.replay()`。主機須持續驅動 `driver.tick()`，橋接層沒有自己的計時器。房間 listener 成功才記確認；失敗可在下次通知或明確重放重試。停止收新工作與排新 tick，等進行中的 tick 完成；房間仍訂閱時做最後一次 replay，再依序等 `service.close()`、`seats.close()`，最後關驅動器的 store。即使最後補送失敗，也保留帳本供下次重啟。

橋接層以自己的 SQLite 檔保存「房間＋成員 session → 分頁」、每次送件的目標與收據、每個回覆事件的送達時間；正文只在既有房間及驅動器資料庫。每組資料庫只限一個主機、一個房間訂閱者，同組備份還原。驅動器保留舊席列，所以缺列、已結束或明確的 `terminal_gone` 才換頁；`unknown`、一般故障或等待都不換。換頁不搬移舊佇列；新句只帶房間提供的未讀上下文，不是舊 CLI 全部對話。開好分頁但還沒寫對應就斷電，可能留下孤立分頁；沒有 hook 時，確認完成只能貼空首答。
