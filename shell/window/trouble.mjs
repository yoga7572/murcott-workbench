// The page that says why Murcott did not open: what is missing, how to put it right, and the details.
// In Traditional Chinese and in English, always both: what goes wrong here may be what the language is kept in.
const SAID = {
  home: {
    zh: at => ({ title: 'Murcott 沒辦法使用自己的資料夾',
      fix: `Murcott 的東西都放在 ${at.home ?? '同一個資料夾'}。先讓自己可以寫入那裡（在 Finder 選「取得資訊」，看「共享與權限」），或把 MURCOTT_HOME 設成別的資料夾，再重新打開 Murcott。` }),
    en: at => ({ title: 'Murcott cannot use its folder',
      fix: `Murcott keeps everything in ${at.home ?? 'one folder'}. Allow yourself to write there (in Finder: Get Info, Sharing & Permissions), or set MURCOTT_HOME to another folder, then open Murcott again.` }) },
  programs: {
    zh: at => ({ title: at.program ? `${NAMES[at.program].zh}沒有裝好` : '終端要用的程式沒有裝好',
      fix: '這一份 Murcott.app 可能不完整，或是磁碟滿了。用 tools/pack-app.sh 重新打包，或重新複製一份，再打開 Murcott。' }),
    en: at => ({ title: at.program ? `${NAMES[at.program].en} could not be put in place` : 'The programs for the terminals could not be put in place',
      fix: 'This copy of Murcott.app may be incomplete, or the disk full. Make the app again with tools/pack-app.sh or copy it again, then open Murcott again.' }) },
  page: {
    zh: () => ({ title: '視窗的畫面檔不見了',
      fix: '這一份 Murcott.app 不完整。用 tools/pack-app.sh 重新打包，或重新複製一份，再打開 Murcott。' }),
    en: () => ({ title: 'The page of the window is missing',
      fix: 'This copy of Murcott.app is incomplete. Make it again with tools/pack-app.sh or copy it again, then open Murcott again.' }) },
  backend: {
    zh: () => ({ title: '終端後端（herdr-core）沒有啟動',
      fix: '結束 Murcott 再打開一次。如果還是一樣，把 Mac 重新開機，再打開 Murcott。沒有任何東西被停掉，正在跑的終端會繼續跑。' }),
    en: () => ({ title: 'The terminal backend (herdr-core) did not start',
      fix: 'Quit Murcott and open it again. If it says the same, restart the Mac, then open Murcott again. Nothing was ended: terminals that run go on.' }) },
  host: {
    zh: () => ({ title: 'Murcott 的主機程式沒有啟動',
      fix: '結束 Murcott 再打開一次。如果還是一樣，下面的 Details 寫著它停在哪裡。沒有任何東西被停掉，正在跑的終端會繼續跑。' }),
    en: () => ({ title: 'The Murcott host did not start',
      fix: 'Quit Murcott and open it again. If it says the same, the details below say what stopped it. Nothing was ended: terminals that run go on.' }) },
  'host-gone': {
    zh: () => ({ title: 'Murcott 的主機程式停了',
      fix: '先把視窗裡還沒存的文字複製出來，再結束 Murcott、重新打開，分頁會回來。正在跑的終端會繼續跑。' }),
    en: () => ({ title: 'The Murcott host has stopped',
      fix: 'Copy unsaved text out of the window first. Then quit Murcott and open it again; your tabs come back. Terminals that run go on.' }) }
}
const NAMES = {
  'herdr-core': { zh: '終端後端（herdr-core）', en: 'The terminal backend (herdr-core)' },
  'murcott-term': { zh: '終端連線程式（murcott-term）', en: 'The terminal client (murcott-term)' }
}

/** `step`: one of the above. → { zh: { title, fix }, en: { title, fix }, details, log } */
export function trouble({ step, error, home, log }) {
  const said = SAID[step] ?? SAID.host, at = { home, program: error?.program }
  return { zh: said.zh(at), en: said.en(at), details: String(error?.message ?? error).trim(), log }
}
const plain = text => String(text).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const part = (lang, what, { title, fix }) => `<section lang="${lang}"><h1>${plain(title)}</h1><h2>${what}</h2><p>${plain(fix)}</p></section>`
export const troublePage = ({ zh, en, details, log }) => 'data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Murcott</title><style>
:root { color-scheme: light dark }
body { font: 14px/1.6 -apple-system, sans-serif; max-width: 600px; margin: 40px auto; padding: 0 32px }
h1 { font-size: 20px; line-height: 1.3 } h2 { font-size: 13px; margin: 16px 0 4px } section { margin-bottom: 32px }
p { margin: 0; overflow-wrap: anywhere } pre { font: 12px/1.5 ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; margin: 0 }
</style>${part('zh-Hant', '怎麼補', zh)}${part('en', 'What to do', en)}
<h2>Details</h2><pre>${plain(details)}</pre><h2>Log</h2><pre>${plain(log)}</pre></html>`)
