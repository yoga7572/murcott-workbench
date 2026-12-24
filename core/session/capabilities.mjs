// What a host that starts CLIs and reads back what they report can do for a chat. The page asks for these
// names before it offers anything, so a name here is a promise and one that is missing hides a control.
export const CHAT_CAPABILITIES = ['agent-session.structured.v1', 'agent-session.item-detail.v1', 'agent-session.attachments.v1', 'bots.mobile.v1',
  // Its cards: take a structured answer, take back one card, stop the whole conversation without a turn's
  // name, stop again without harm, and set the permission mode.
  'agent-session.question-answers.v1', 'agent-session.prompt-cancel.v1', 'agent-session.conversation-stop.v1',
  'agent-session.repeated-stop.v1', 'agent-session.permission-modes.v1', 'agent-session.permission-own.v1',
  // What is said while the CLI works waits here, can be changed or deleted there, and is typed only into a CLI at rest.
  'agent-session.queued-messages.v2', 'agent-session.queued-message-edit.v1', 'agent-session.typed-at-rest.v1']
