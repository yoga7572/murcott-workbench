// UI chrome only. Evidence text, examples, and wire/runtime error details
// are not translated here.
const catalogs = {
  'zh-CN': {
    people:{product:'产品负责人',developer:'开发',reviewer:'复核',panel:'本地讨论'},
    work:{DONE:'已交件',BLOCKED:'执行受阻',NO_RECEIPT:'未收件',HIDDEN:'暂不可见'},
    verdict:{FAIL:'未通过',PASS:'通过',UNDECIDED:'待判断'},
    kind:{say:'消息',aside:'旁问',reply:'回复',rule:'裁决',dispatch:'派单',candidate:'候选',
      receipt:'回执',counter:'反例',ask:'请本人判断',judge:'验收'},
    unassigned:'未派单', noCandidate:'暂无候选', title:'协作记录',
    searchHint:'搜索本任务的原话、证据或编号', noteHint:'发一条讨论消息，不改变任务范围',
    noteLength:'消息超过 2000 字符，请缩短后重试。',
    needIdentity:'启动方须提供项目与观看席位。', statusUnbound:'无法读取：缺少身份',
    readError:'无法读取最新记录，请检查本地账本。', statusError:'读取失败',
    postError:'送达未知，请刷新核对。不会自动重发。',
    redacted:'正文与引用暂不可见', oldRecord:'早于现行裁决', oldJob:'派单早于现行裁决',
    original:'原话', ruleVersion:v=>'裁决 v'+v, acceptance:v=>'验收：'+v,
    previousFailure:'上次未通过', hiddenCount:n=>'此视图有 '+n+' 笔记录全部或部分隐藏',
    reviewerCounter:'独审反例', otherCounter:'其他人反例', otherCandidate:c=>'其他候选 '+c,
    voided:'已作废', obsolete:'已过期', loading:'读取中', idle:'尚未读取',
    search:'搜索', refresh:'刷新', searchResults:'搜索结果', recent:'最近消息',
    busy:'处理中', post:'发到讨论'
  },
  'zh-TW': {
    people:{product:'產品負責人',developer:'開發',reviewer:'複核',panel:'本機討論'},
    work:{DONE:'已交件',BLOCKED:'執行受阻',NO_RECEIPT:'未收件',HIDDEN:'暫不可見'},
    verdict:{FAIL:'未通過',PASS:'通過',UNDECIDED:'待判斷'},
    kind:{say:'訊息',aside:'旁問',reply:'回覆',rule:'裁決',dispatch:'派單',candidate:'候選',
      receipt:'回執',counter:'反例',ask:'請本人判斷',judge:'驗收'},
    unassigned:'未派單', noCandidate:'尚無候選', title:'協作記錄',
    searchHint:'搜尋本任務的原話、證據或編號', noteHint:'發一則討論訊息，不變更任務範圍',
    noteLength:'訊息超過 2000 字元，請縮短後重試。',
    needIdentity:'啟動方須提供專案與觀看席位。', statusUnbound:'無法讀取：缺少身分',
    readError:'無法讀取最新記錄，請檢查本機帳本。', statusError:'讀取失敗',
    postError:'送達狀態未知，請重新整理確認。不會自動重送。',
    redacted:'正文與引用暫不可見', oldRecord:'早於現行裁決', oldJob:'派單早於現行裁決',
    original:'原話', ruleVersion:v=>'裁決 v'+v, acceptance:v=>'驗收：'+v,
    previousFailure:'上次未通過', hiddenCount:n=>'這個視圖有 '+n+' 筆記錄全部或部分隱藏',
    reviewerCounter:'獨審反例', otherCounter:'其他人反例', otherCandidate:c=>'其他候選 '+c,
    voided:'已作廢', obsolete:'已過期', loading:'讀取中', idle:'尚未讀取',
    search:'搜尋', refresh:'重新整理', searchResults:'搜尋結果', recent:'最近訊息',
    busy:'處理中', post:'發到討論'
  },
  en: {
    people:{product:'Product owner',developer:'Developer',reviewer:'Reviewer',panel:'Local discussion'},
    work:{DONE:'Delivered',BLOCKED:'Blocked',NO_RECEIPT:'No receipt',HIDDEN:'Hidden'},
    verdict:{FAIL:'Failed',PASS:'Passed',UNDECIDED:'Pending'},
    kind:{say:'Message',aside:'Aside',reply:'Reply',rule:'Ruling',dispatch:'Assignment',candidate:'Candidate',
      receipt:'Receipt',counter:'Counterexample',ask:'Ask the owner',judge:'Acceptance'},
    unassigned:'Unassigned', noCandidate:'No candidate', title:'Workbench',
    searchHint:'Search this task for quotes, evidence, or IDs', noteHint:'Post a note without changing the task scope',
    noteLength:'The message exceeds 2,000 characters. Shorten it and try again.',
    needIdentity:'The launcher must supply a project and viewer.', statusUnbound:'Cannot read: missing identity',
    readError:'Unable to read the latest records. Check the local ledger.', statusError:'Read failed',
    postError:'Delivery is unknown. Refresh to check. This note will not be resent automatically.',
    redacted:'Text and references are temporarily hidden', oldRecord:'Predates current ruling',
    oldJob:'Assignment predates current ruling', original:'Original request',
    ruleVersion:v=>'Ruling v'+v, acceptance:v=>'Acceptance: '+v, previousFailure:'Previous failure',
    hiddenCount:n=>n===1?'1 record is fully or partly hidden':n+' records are fully or partly hidden',
    reviewerCounter:'Review counterexample', otherCounter:'Other counterexample', otherCandidate:c=>'Other candidate '+c,
    voided:'Voided', obsolete:'Obsolete', loading:'Reading', idle:'Not yet loaded',
    search:'Search', refresh:'Refresh', searchResults:'Search results', recent:'Recent messages',
    busy:'Working', post:'Post note'
  }
}

export const panelLocales = Object.freeze(Object.keys(catalogs))
export const panelStrings = locale => Object.hasOwn(catalogs,locale) ? catalogs[locale] : catalogs['zh-CN']
