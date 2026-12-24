import { useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { subscribeTranslationScope } from './i18n'
import {
  getTranslationScopeKey,
  TranslationScopeContext,
  translationScopeValue,
  type Translate
} from './use-translate'

/** Feeds useTranslate()/useIntlLocale(); detached React roots need their own. */
export function TranslationScopeProvider({
  children,
  awaitingLanguage = false
}: {
  children: ReactNode
  awaitingLanguage?: boolean
}): React.JSX.Element {
  const scopeKey = useSyncExternalStore(
    subscribeTranslationScope,
    getTranslationScopeKey,
    getTranslationScopeKey
  )
  const value = useMemo(
    () => ({ ...translationScopeValue(scopeKey), awaitingLanguage }),
    [scopeKey, awaitingLanguage]
  )
  return (
    <TranslationScopeContext.Provider value={value}>{children}</TranslationScopeContext.Provider>
  )
}

const noWords: Translate = () => ''

/** Draws its children without words until the person's language is there, rather than in English first. */
export function WordsOnceLanguageReady({ children }: { children: ReactNode }): React.JSX.Element {
  const scope = useContext(TranslationScopeContext)
  const value = useMemo(() => (scope?.awaitingLanguage ? { ...scope, t: noWords } : scope), [scope])
  return (
    <TranslationScopeContext.Provider value={value}>{children}</TranslationScopeContext.Provider>
  )
}
