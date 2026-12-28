# 本機 RPC 主機（連線契約 v0）

Node 24，無額外依賴。從倉庫根目錄可直接啟動空骨架：

```sh
node --input-type=module <<'JS'
import { createRpcHost } from './core/rpc/host.mjs'
import { serveRpc } from './core/rpc/serve.mjs'
const host = createRpcHost({
  demoDir: './core/rpc/demo', tapeDir: './core/rpc/tape', callsLog: './calls.jsonl'
})
const server = await serveRpc(host, { port: 0 })
console.log(server.url) // 僅交給本機畫面，網址內含當次權杖
console.warn(host.warnings)
process.once('SIGINT', () => server.close())
JS
```

正式啟動器可另外傳入 `staticDir` 供應畫面資產，頁面網址必須是
`http://127.0.0.1:<server.port>`。不指定 runtimeId / token 時每次自動產生。
權杖只在本機使用；收到不符的路徑、權杖或 Origin 時回 401。關閉時
`await server.close()` 會收掉連線。沒有對外連線或外部命令。

## 四層，由上而下

1. **real**：先註冊 `host.method(name, (params, ctx) => result)` 或
   `host.stream(name, (params, ctx, emit) => teardown)`。訂閱可呼叫
   `emit.result(x)`、`emit.binary(bytes)`、`emit.end()`。ctx 提供
   `id`、`runtimeId`、`signal`、`onBinary(listener)`（回傳解除函式）；
   取消方法可呼叫 `ctx.endSubscription(id)`，僅作用於當前連線。
2. **demo**：指定目錄下的 `.json`，方法名對應 `{result}`；
   `byParams:[{params,result}]` 優先於通用 result；
   訂閱用 `{events:[...],end:true|false}`。
3. **tape**：指定目錄下的 `.jsonl`，一列一筆 call、sub、sub-event、
   sub-binary、sub-end。分呼叫/訂閱比對，巢狀物件鍵排序後先找完全相同
   參數的最後一筆，再找方法名最後一筆（檔名排序、檔內原順序；
   sid 以檔案為界）。有 sub-end 才主動送結束；壞行跳過。檔案先洗掉
   權杖、配對資料與私人路徑；主機不會自動錄製或清洗。
4. **default**：以最後一個點號後的名稱套用原預設規則。沒有參數
   （省略或空陣列）的兩個特殊方法回 0；不能用 JSON 表示的 undefined
   回 null。末段 on 開頭或 stream:true 為訂閱，預設不回事件。

另有一個標記 **empty**：`host.empty(rule)` 指名的方法若落在 demo 或 tape，而答案裡沒有任何編造的內容
（空清單、「沒接」、「沒有這個功能」），`_meta.source` 就寫 `empty`，畫面右下角的「Demo data」不把它算進去。
名單在 `core/rpc/absent.mjs`，每一個都逐一看過答案；加方法進去之前要先看過它回什麼。
錄來的答案若說的是別人的視窗或電腦（`status.get` 的能力、`ui.recordFeatureInteraction`、`layout.subscribe`），
真模式改由主機自己回答，不拿帶子頂替。

`host.warnings` 是啟動讀取示範/帶子時的警告快照；
`host.calls()` 及 callsLog JSON Lines 每方法一列，kind/source 為最近一次
選中的層，count 為當次主機總次數（含未出事件的訂閱或處理器失敗）。
不記參數；寫檔失敗不影響 RPC，記憶體快照仍可取出。成功回應帶 source，
失敗依契約只帶 runtimeId。

## 專案與工作樹

`core/rpc/main.mjs` 預設註冊 `core/repo/`（真的專案、工作樹、`git.status`）與
`runtime.clientEvents.subscribe`。登記存在 `<state>/repo.sqlite`；沒給 `--state`
時只在記憶體，關掉就沒有。加 `--demo` 則兩者都不註冊，照舊顯示示範資料。
右側面板的唯讀資料（檔案樹、讀檔、監看、分支比較、單檔差異）也在這裡，路徑一律
先確認解開連結後仍在該工作樹內。圖片、PDF、大檔走 `files.readPreview`（整份回應 4 MiB 內）、
`files.stat`、`files.readChunk`（一塊最多 512 KiB）；提交歷史與本機分支清單也是真的。
搜尋（`files.search`，用 `git grep`）、快速開檔與檔案清單、存檔與新建、暫存與提交也是真的。
搜尋與清單一律照 `.gitignore`，畫面帶 `includeIgnored` 也一樣；最多 2000 處、12 秒，到了就回 `truncated`。
存檔先寫暫存檔再改名，磁碟上的檔在畫面讀過之後變了就回 `diskConflict`，不覆蓋；`.git` 裡一律不寫。
提交用使用者自己的設定與 hook，五分鐘沒完就連同 hook 的子行程一起結束，訊息從標準輸入給。
bot 與房間的資料夾（工作區編號 `folder:<編號>`，路徑由 `folderOf` 給）也能看、搜、存檔；裡面沒有自己的 `.git` 資料夾時
改用走訪（最多 5 萬檔、8 秒，跳過 `node_modules` 一類），要 git 的方法回 `not_a_git_repository`，且 git 不往上層找。
寫檔請求要帶 `expectedExecutionHostId`（這台主機是 `local`），沒帶或指到別台就回 `host_changed`，不寫。
專案是真的時主機才宣告 `files.mutation-ownership.v1`、`files.write.disk-precondition.v1`、`files.write.identical-noop.v1`、`files.pathsExist`、`files.write.staged.v1`、`files.replace-with-upload.v1`。
分塊存在主機記憶體，每份最多 50 MiB、全主機最多 8 份、閒置兩分鐘丟掉；主機不知連線，故未做每條連線最多 2 份、100 MiB 的上限。
`files.writeBase64`、`files.uploadBegin`、`files.uploadCommit`、`files.commitUpload`、`files.formatText`、`files.writeTerminalArtifact`、`files.hostPathsExist` 照舊未做；不宣告其他能力。
主機結束時（`close()`、SIGTERM、SIGINT、SIGHUP、父行程的管線斷掉）先結束自己起的每個 git 連同它的 hook，
等它們真的不在了才關資料庫；被 SIGKILL 的主機做不到這件事，自己脫離行程群的 hook 也管不到。
還不會做的列在 `core/repo/unbuilt.mjs`：會改東西的一律回 `not_built` 加一句說明，
只讀的回形狀正確的「沒有」。沒接 GitHub 等服務，審查查詢固定回「沒有」。
還沒做的方法仍由示範、帶子、預設三層回答，回應的 `_meta.source` 看得出來。
只用本機的 git，不抓取、不推送；刪除工作樹只走 `git worktree remove`，分支留著。

## 限制

以下講的是 `createRpcHost` 本身，不含上一節。

沒有內建真實處理器、畫面、終端、配對、TLS 或遠端機器連線。
只讀啟動器明確指定的資料目錄與靜態資產，無家目錄探索；不要將私人目錄
當作資產目錄。目錄內容由本機啟動器信任與控制，不應邊服務邊更換。
訂閱帶二進位時一條連線只放一個；帶子立即重播，不模擬錄製時間。
單則訊息上限 16 MiB，無定時心跳；靜默訂閱保留至取消或斷線。
在 JSON 不合法、欄位缺失、ID 重複尚在處理時忽略該訊息。
這是骨架：畫面收到示範/預設回應並不代表執行了真實動作。

測試：`node --test "tests/rpc-*.test.mjs"`（網路測試需本機 TCP）。
