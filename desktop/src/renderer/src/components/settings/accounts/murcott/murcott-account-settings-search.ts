import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../../search/settings-search-keywords'

export const getMurcottAccountSettingsSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.murcottAccount.account', 'Murcott account'),
    description: translate(
      'auto.components.settings.murcottAccount.searchDescription',
      'Sign in or out of the account used by Artifacts and Murcott Relay.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.murcottAccount.keywordAccount',
        'account'
      ),
      ...translateSearchKeyword('auto.components.settings.murcottAccount.keywordLogin', 'login'),
      ...translateSearchKeyword('auto.components.settings.murcottAccount.keywordLogout', 'logout'),
      ...translateSearchKeyword('auto.components.settings.murcottAccount.keywordSignIn', 'sign in'),
      ...translateSearchKeyword(
        'auto.components.settings.murcottAccount.keywordSignOut',
        'sign out'
      ),
      ...translateSearchKeyword('auto.components.settings.murcottAccount.keywordRelay', 'relay'),
      ...translateSearchKeyword('auto.components.settings.murcottAccount.keywordCloud', 'cloud')
    ]
  }
])
