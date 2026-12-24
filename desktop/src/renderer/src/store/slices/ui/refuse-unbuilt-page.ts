import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { isBuilt } from '../../../../../shared/murcott/unbuilt-entries'

/** For the links left inside cards and results: says so instead of opening a page that cannot work. */
export function refuseUnbuiltPage(page: string): boolean {
  if (isBuilt(`page.${page}`)) {
    return false
  }
  toast(translate('ui.pageNotBuilt', 'This page is not in Murcott yet'), { id: 'page-not-built' })
  return true
}
