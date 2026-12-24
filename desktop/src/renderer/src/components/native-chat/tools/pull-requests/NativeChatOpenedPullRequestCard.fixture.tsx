import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatOpenedPullRequestCard } from './NativeChatOpenedPullRequestCard'
import type { NativeChatOpenedPullRequest } from '../../../../../../shared/native-chat/tools/native-chat-opened-pull-requests'

const pullRequest: NativeChatOpenedPullRequest = {
  provider: 'github',
  url: 'https://github.com/murcottapp/murcott/pull/3',
  slug: { owner: 'murcottapp', repo: 'murcott' },
  number: 3
}

// Keyboard focus shows the Hide button, as card hover does, without a pointer in the headless shot.
function focusHide(frame: HTMLElement): void {
  frame.ownerDocument.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
  frame.querySelector<HTMLButtonElement>('button')?.focus()
}

export const card = defineFixture({
  width: 560,
  render: () => <NativeChatOpenedPullRequestCard pullRequests={[pullRequest]} />
})
export const hideShown = defineFixture({
  width: 560,
  render: () => <NativeChatOpenedPullRequestCard pullRequests={[pullRequest]} />,
  interact: focusHide
})
export const severalOpened = defineFixture({
  width: 560,
  render: () => (
    <NativeChatOpenedPullRequestCard
      pullRequests={[
        pullRequest,
        { ...pullRequest, url: 'https://github.com/murcottapp/murcott/pull/4', number: 4 },
        {
          provider: 'github',
          url: 'https://github.com/murcottapp/website/pull/12',
          slug: { owner: 'murcottapp', repo: 'website' },
          number: 12
        }
      ]}
    />
  ),
  interact: (frame) => frame.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click()
})
