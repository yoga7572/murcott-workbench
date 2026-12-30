# 本機 bot 名冊與家

一個 bot 是名字、CLI 種類和空資料夾。登記不啟動程式、不接廠商服務、不產生記憶檔，也不代替使用者登入。

**主機接線。** 用 `createBots({db, homesRoot, wantedRoot?, emit, clock, ids, inUse?, log?})`（`registry.mjs`）。`db` 是主機指定的 SQLite 檔或 `:memory:`；`homesRoot` 是專用絕對路徑，父目錄已存在且受本人控制。`wantedRoot`（主機的 `MURCOTT_BOTS_HOME`）是本人另選的位置，父目錄會代建；用不了就記一句並改用 `homesRoot`。第一個資料夾建立後位置就固定：之後給別的位置，仍用原來的並記一句，不搬動任何資料夾。傳入毫秒時鐘、跨重啟唯一的字串編號產生器、不中斷寫入的同步事件發送器。結束時先 `await rooms.close()`，再 `bots.close()`。

- 把 `bots.roster` 與 `bots.homes` 傳入 `createRoomService`；`roster.list()` 從同一份紀錄投影出本機成員、外觀、代理種類、暫停狀態。房間啟動就緒後註冊其 RPC。另以 `registerBotsRpc(host,bots)`（`rpc.mjs`）接到本人已驗證的主機；若還有其他資料夾／群組提供者，主機須合併清單，不能用後註冊覆蓋前者。
- `homes.create({groupId,name})` 回 `{folder,folderWorkspaceId}`；`homes.pathOf(原始 folderWorkspaceId)` 查仍屬本包的實體目錄，缺失、替換或未知回 `null`。畫面的終端分頁用 `folder:<folderWorkspaceId>`，合成 repoId 是 `folder-workspace:<projectGroupId>`，兩者都不是檔案路徑。
- 房間主機應傳同步 `inUse(botId)`，涵蓋該成員的所有房間；另把房間成員異動與刪 bot 排序，不把跨資料庫的先查後刪當成交易。缺此接點時名冊不知道房間存在。原主機會退群，本包不越權：仍在用就拒絕，讓本人先移除成員。
- **刪房要接第二步。** 主機先從房間取得、保留其 `folderWorkspaceId`，確認刪房成功後呼叫 `homes.remove(id)`（可重試）。基準房間服務沒有呼叫它；只註冊兩套 RPC 不會自動清理，兩個 SQLite 檔也不會一起提交。

**畫面能收到的。** `bots.list → {bots}`；`bots.create / bots.update → {bot}`；`bots.delete → {deleted:true}`；`folderWorkspace.list → {folderWorkspaces}`；`projectGroup.list → {groups}`。有家才列「Bots」群組（manual＋parentPath，沒有虛構 hidden 欄位）。建立、改名、刪除先發 reposChanged，再發 botsChanged；只改暫停／外觀不發目錄事件。改名保留原路徑；刪 bot 一律留下它的資料夾，空的也留（畫面的確認框這樣承諾），`deleteFolder` 旗標不改變這件事；刪房間才收掉空目錄，有內容就完整保留。

**限制。** 不註冊 roster RPC、圖片上傳、分享、連接器、匯入或席位方法；工作項目由 core/items 提供。畫面可取得新 bot，但自動開首頁、招呼、許可、即時串流都不在這層；New bot 的能力旗標與 CLI 選單須主機提供。沒有桌面、真席位或 macOS 實測。檔案系統與 SQLite 不是單一交易：程序當機可能留下未登記空目錄，之後配置會避開而不接管。根目錄不可被不受信任的程序同時搬移；節點身分檢查不等於跨程序的目錄鎖。

**資料夾工作區（`folders.mjs`）。** 由 `registerBotsRpc` 一起註冊。`folderWorkspace.show`、`getPathStatus`（資料夾不見、被換掉、不是資料夾都分得出來）、`update`（名字、備註、封存、未讀、釘選、排序、狀態、差異留言）是真的，存在 `bot_home_notes` 表。`create`、`delete` 以一句話拒絕：家隨 bot 或房間建立與刪除。改資料夾名字會讓分頁標題跟著變，但不改 bot 的名字；之後改 bot 的名字會蓋掉資料夾的名字。

**一對一聊天（`chats.mjs`）。** `chats = createBotChats({bots, book, driver, rescan})`，再 `registerBotsRpc(host, bots, {chats})` 才有 `bots.chat.open`。`book` 是分頁簿，`driver` 是席位驅動器，沒有終端後端時兩者傳 `null`；`rescan` 重新找一次裝了哪些 CLI。每個 bot 一個固定的 `sessionId`（UUID），存在 `bot_chats` 表，重啟、關分頁、CLI 重開都不變；第一次成功打開後寫進 bot 紀錄的 `chatSessionId`，畫面靠它認出首頁。它的席位是 bot 資料夾裡、由本層開的那個 CLI 分頁：驅動器說還在而且分頁簿也有才沿用，否則開新的。使用者自己在那個資料夾開的 CLI 分頁不會被拿來用。沒裝 CLI、資料夾不見、沒有後端時以 `invalid_argument` 加一句完整的英文句子拒絕（畫面只肯照登這種），不回 `sessionId`。`seatOf(sessionId)`／`sessionOf(seatId)` 只說現在的對應；換過的舊席位回 `null`。`chatOf(sessionId)` 給會話層用：`live()` 說這個聊天的 CLI 還在不在（判準與打開時相同），`reopen()` 等於再打開一次這個 bot，按「重新收話」或 CLI 不在時從聊天送話都走它（開在舊分頁旁邊，再收掉舊分頁；舊分頁裡有本人的程式佔著鍵盤就留著，回 `{kept:true}`）；不是 bot 自己的聊天就回 `null`。換新席位時，舊席位還在排隊的話一律取消，不搬到新的 CLI；新的 CLI 接續舊席位的對話，並帶上建立 bot 時選的模型、力度與許可（見 `core/agent/README.md`）。Claude 做不到的選項在 `bots.create` 就拒絕。

**沒有的東西（`nothing.mjs`）。** 工作項目、背景工作、連接器、配對的伺服器、重啟後待續的聊天等十九個查詢，回畫面認得的「什麼都沒有」。形狀不確定的方法不放進去。

`chats.botOf(seatId)` reads the member of its current home-chat seat without opening a chat.
The member door also checks room seats through the room service, not by a name supplied by a CLI.
