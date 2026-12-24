import { redactKagiSessionToken } from './navigation/browser-url'
import { MURCOTT_BROWSER_BLANK_URL } from './browser-blank-page'

export function getBrowserDisplayTitle(title: string | null | undefined, url: string): string {
  if (
    url === 'about:blank' ||
    url === MURCOTT_BROWSER_BLANK_URL ||
    title === 'about:blank' ||
    title === MURCOTT_BROWSER_BLANK_URL
  ) {
    return 'New Tab'
  }
  return redactKagiSessionToken(title || url) || 'New Tab'
}
