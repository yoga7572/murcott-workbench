# CLI 分頁的啟動

`openAgents`（`service.mjs`）替每個跑 CLI 的分頁開一個席位；這裡只記怎麼啟動。

**經本人的 shell（`cli.mjs`）。** 分頁跑的是 `$SHELL -ilc '<固定的一段>' claude <接續編號或空字串> <參數…>`，那一段用名字叫 `claude`，所以本人啟動檔裡的函式與別名照常生效。參數都走 `"$@"`，不會成為指令文字。「裝了沒有」也在同一種 shell 裡問 `command -v`：函式、別名、執行檔都算。答案夾在兩個記號之間，啟動檔印的雜訊不影響；`MURCOTT_*` 不給啟動檔看；十秒沒答完就結束那個 shell，開啟時以 `agent_lookup_failed` 說明是 shell 沒啟動完，不說成沒裝。fish 等語法不同的 shell 只問它的 `PATH`，之後用完整路徑啟動（函式與別名不適用）。終端只多拿到 `MURCOTT_SEAT`、`MURCOTT_HOOK_SPOOL`，接續時另有 `MURCOTT_BEGAN`。

**接續（`past.mjs`）。** `launch({after})` 帶前一個席位，就從它的 hook 紀錄找最後一個有過回合的 CLI 工作階段，加 `--resume <編號>`。CLI 的對話檔只問在不在，不讀內容；不在就直接開新的。接不上有兩種，都在同一個分頁裡改開新的，排著的話不重送也不丟：

- CLI 還沒開始（沒有 `SessionStart`）就以非零結束。
- 停在選單：六十秒（`beginMs`）沒有開始，而且終端沒有說在等本人回答，就對這個終端自己的行程群組送一次 SIGTERM。不按任何鍵。

CLI 開始前分頁被關或電腦關機，下次仍接同一段；CLI 還沒開始就自己正常結束的（例如本人在選單按離開），分頁跟著結束，下次開新的。

**本人選的（`options.mjs`）。** 模型、力度、許可變成 `--model`、`--effort`、`--permission-mode`；快速模式寫進設定檔的 `fastMode`。沒選的不帶，沿用本人的設定。做不到的選項以一句英文拒絕，不默默略過。啟動後不改，也不在 CLI 裡打 `/model`。
