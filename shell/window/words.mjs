// The few words the window says itself, in the language of the Mac: the menu's two ways to leave and the
// question before everything is ended. The page has its own words and its own setting.
const WORDS = {
  en: {
    recordQuestion: 'Record your decision for both members?', record: 'Record decision',
    recordScope: 'Writes to the linked local record. No merge, push or release.',
    projectPages: name => `Choose the folder linked by .meta in ${name}. Project pages open read-only.`,
    quit: 'Quit Murcott', stopAll: 'Stop All Terminals and Quit…',
    question: 'Stop all terminals and quit Murcott?', yes: 'Stop All and Quit', no: 'Cancel',
    running: n => n === 1 ? '1 terminal still running:' : `${n} terminals still running:`, none: 'No terminal is running.',
    more: n => `and ${n} more`, ends: 'What runs in them is ended.', failed: 'The terminals could not be stopped.', ok: 'OK'
  },
  'zh-Hant': {
    recordQuestion: '要把這項裁決交給兩位成員嗎？', record: '確認寫回',
    recordScope: '寫回已連接的本機紀錄。不會合併、推送或發布。',
    projectPages: name => `選擇「${name}」的 .meta 指向的資料夾。專案頁面只供閱讀。`,
    quit: '結束 Murcott', stopAll: '停掉全部終端並結束…',
    question: '要停掉全部終端並結束 Murcott 嗎？', yes: '全部停掉並結束', no: '取消',
    running: n => `還有 ${n} 個終端在跑：`, none: '沒有終端在跑。',
    more: n => `還有 ${n} 個`, ends: '在裡面跑的東西會一起結束。', failed: '終端停不下來。', ok: '好'
  },
  'zh-Hans': {
    recordQuestion: '把这项裁决交给两位成员吗？', record: '确认写回',
    recordScope: '写回已连接的本机记录。不会合并、推送或发布。',
    projectPages: name => `选择“${name}”的 .meta 指向的文件夹。项目页面只供阅读。`,
    quit: '退出 Murcott', stopAll: '停止全部终端并退出…',
    question: '要停止全部终端并退出 Murcott 吗？', yes: '全部停止并退出', no: '取消',
    running: n => `还有 ${n} 个终端在运行：`, none: '没有终端在运行。',
    more: n => `还有 ${n} 个`, ends: '在里面运行的程序会一起结束。', failed: '无法停止终端。', ok: '好'
  }
}

/** `languages`: as macOS has them, the one liked best first. The script decides, not the region: zh-Hans-TW is Simplified. */
export function wordsFor(languages) {
  try {
    const { language, script } = new Intl.Locale(languages[0]).maximize()
    return WORDS[`${language}-${script}`] ?? WORDS.en
  } catch { return WORDS.en }
}
