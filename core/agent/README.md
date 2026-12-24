# CLI 分頁的啟動

`openAgents`（`service.mjs`）替每個跑 CLI 的分頁開一個席位；這裡只記怎麼啟動。

**經本人的 shell（`cli.mjs`）。** 分頁跑的是 `$SHELL -ilc '<固定的一段>' claude <接續編號或空字串> <參數…>`，那一段用名字叫 `claude`，所以本人啟動檔裡的函式與別名照常生效。參數都走 `"$@"`，不會成為指令文字。「裝了沒有」也在同一種 shell 裡問 `command -v`：函式、別名、執行檔都算。答案夾在兩個記號之間，啟動檔印的雜訊不影響；`MURCOTT_*` 不給啟動檔看；十秒沒答完就結束那個 shell，開啟時以 `agent_lookup_failed` 說明是 shell 沒啟動完，不說成沒裝。fish 等語法不同的 shell 只問它的 `PATH`，之後用完整路徑啟動（函式與別名不適用）。終端只多拿到 `MURCOTT_SEAT`、`MURCOTT_HOOK_SPOOL`，接續時另有 `MURCOTT_BEGAN`。

**接續（`past.mjs`）。** `launch({after})` 帶前一個席位，就從它的 hook 紀錄找最後一個有過回合的 CLI 工作階段，加 `--resume <編號>`。CLI 的對話檔只問在不在，不讀內容；不在就直接開新的。接不上有兩種，都在同一個分頁裡改開新的，排著的話不重送也不丟：

- CLI 還沒開始（沒有 `SessionStart`）就以非零結束。
- 停在選單：六十秒（`beginMs`）沒有開始，而且終端沒有說在等本人回答，就對這個終端自己的行程群組送一次 SIGTERM。不按任何鍵。

CLI 開始前分頁被關或電腦關機，下次仍接同一段；CLI 還沒開始就自己正常結束的（例如本人在選單按離開），分頁跟著結束，下次開新的。

**本人選的（`options.mjs`）。** 模型、力度、許可變成 `--model`、`--effort`、`--permission-mode`；快速模式寫進設定檔的 `fastMode`。沒選的不帶，沿用本人的設定。做不到的選項以一句英文拒絕，不默默略過。啟動後不改，也不在 CLI 裡打 `/model`。

**正在跑的（`runs.mjs`）。** 輸入框旁的模型與力度只說 CLI 自己報過的：hook 帶的 `model` 與 `effort.level`，子代理的不算。CLI 從沒報過力度，就用啟動時選的；報過又不再報（換成沒有力度的模型），或兩者都沒有，就不寫力度。沒報過模型就整個不寫。以 `--resume` 接續的 CLI 開始時不報模型，先沿用前一次報的，到下一個帶模型的 hook 為止。

**上一回合沒做完（`stops.mjs`、`status.mjs`）。** 席位因失敗、逾時或用量上限停住時，分頁的 `agentStatus` 是 `done`，另帶 `mainAgent:{state:'done',outcome:'failure',stateStartedAt,failure:{error,held:true,usageLimit?:{resetsAt?}}}`；`error` 是 `error`、`timeout`、`other` 或 `rate_limit`（用量上限）。左欄的專案列、bot 列與右欄都讀這一份。`held` 表示由主機負責收回，畫面不因為過了三十分鐘就當它過期。收回的時機：重新收話、本人再說一句、新的回合開始、重置時間過了。CLI 已離開的席位只在聊天還給「重新收話」時才留著標記。對話換到新席位時（終端後端重開過、CLI 被重開），上一席位的失敗由會話層接過來：聊天那一列還有「重新收話」，新席位的分頁就仍是失敗，直到本人按下、再說一句，或新席位自己開始一個回合。被本人停止的回合、失敗後本人已經處理過的回合都不是「做完」：分頁帶 `sessionBoundary:true`，不帶 `lastAssistantMessage`，畫面照平常的閒置顯示，不算未讀。重置時間只取 CLI 對話檔裡那一行的數字，不從它的句子猜；對話檔沒有那一行時，聊天引的原話可能提到時間，分頁仍照實說沒有。它由會話層給，經 `failures()` 接上、`look(seat)` 通知。本人按「繼續」而 CLI 正在重開時，會話層另經 `startsAgain()` 說明：從按下到第一張卡送進終端，分頁一律是 `working`，不看席位自己報了什麼；三十秒沒有回報就不再這樣說。不經 `agent-session.status-feed.v1`：那個能力仍不宣告。
