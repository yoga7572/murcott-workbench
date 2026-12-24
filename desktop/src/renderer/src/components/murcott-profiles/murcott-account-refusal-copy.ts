// @protected-copy scope=file
import type { Translate } from '@/i18n/use-translate'
import { HOST_COPY } from '../../../../shared/host-copy/host-copy'

/** An Murcott account sign-in failure in the UI language; null for any other code or a
 *  message missing its parameters, so the caller shows the host's English. */
export function murcottAccountRefusalText(
  code: string,
  t: Translate,
  params?: Record<string, string>
): string | null {
  switch (code) {
    case 'murcottAccountCertificateFailed':
      return typeof params?.code === 'string'
        ? t('hostCopy.murcottAccountCertificateFailed', HOST_COPY.murcottAccountCertificateFailed, {
            code: params.code
          })
        : null
    case 'murcottAccountOrgPolicyInvalid':
      return typeof params?.error === 'string'
        ? t('hostCopy.murcottAccountOrgPolicyInvalid', HOST_COPY.murcottAccountOrgPolicyInvalid, {
            error: params.error
          })
        : null
    case 'murcottAccountOrgNotApproved':
      return t('hostCopy.murcottAccountOrgNotApproved', HOST_COPY.murcottAccountOrgNotApproved)
    default:
      return null
  }
}
