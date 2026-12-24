# Interface shell v1

The page is a place to work with agents. Conversation comes first; the audit
trail supports it. The layout, density and quiet monochrome look follow the style
guide of a benchmark desktop workbench (MIT, see `THIRD_PARTY.md`). Murcott keeps
its own name, mark and its evidence step. Do not copy that product's name, logo or
mascots. Any copied code or icon keeps its MIT notice in `THIRD_PARTY.md`.

## Look

- Dark and light, following the device, with a device-local override.
- Dark: canvas `#0a0a0a`, raised `#171717`, side `#2a2a2a`, current row `#353535`,
  text `#f0f0f0`, secondary `#acacac`, line `rgb(255 255 255 / .07)`.
- Light: canvas `#fff`, side `#f5f5f5`, current row `#eaeaea`, text `#0a0a0a`,
  secondary `#696969`, line `#e5e5e5`.
- Colour marks state only: orange needs you, yellow works, green passed, red
  failed, blue unread. The one main button in a view is text-on-background inverted.
  It is, in this order: the verdict in the side panel, the verdict on the card in the
  chat, the next step of a dispatch, or Send. A button that waits for words is not inverted.
- 13px reading text and rows, 12px secondary, 11px captions. Rows are 28-32px on
  a pointer device, 44px on touch. Radius 10, 8, 6. No card inside a card.
- Icons are inline SVG at 16px with a text label or an accessible name.

## Desktop

1. **Icon strip, 44px, far left.** Work, Waiting for you (a bell with the number of
   tasks), All tasks, and Settings at the bottom. It stays when the panel is closed.
   Nothing stands there that does not exist yet.
2. **Panel, 230px, can be closed.** Search. *Getting started* lists `state.setup`, with the
   command that repairs each line; it can be hidden once nothing is missing. *Agents*:
   avatar, name, last line of activity, age. *Projects*: one row per project with its
   tasks under it in *Waiting for you*, *Under way* and *Resting*. A task is in exactly one
   of them, once, whatever number of agents wait in it. Accepted tasks are one line with a
   number, opened by a click. The bell shows only the first group. The row of the
   project also opens its documents and a new task.
3. **Centre.** A tab per open task, and at the top right the five parts of the side panel.
   Under it the task's title and one line that says what it waits for, or who works.
   Choosing that line goes there. The transcript is a 720px column in time order: the owner's
   words in a bubble on the right, a side question in a dashed one; an agent's words
   beside its avatar. Each tool call is one line, opened by a click, and consecutive calls
   fold. Dispatches, counterexamples and verdicts are quiet lines in the middle.
   What waits for the owner is a card: a candidate with what the host's checks found, the open
   counterexamples, the number of changed places and, last and named as such, what
   the agent says itself; or a question, with the end of its terminal.
   The host's own run of the checks is a card too: the commit it ran on, and one line per
   command with its exit code and time, opened for the end of the output and its hash.
4. **Composer**, at the bottom of the column. Typing `@`, or the `@` button, opens the list
   of agents. Each row says what choosing it does now, or why it cannot be chosen. The host
   decides that (`composer.at`, [ui-v1](ui-v1.md)). The chosen agent stands above the
   words and is let go after sending. **Only that choice starts work.** A name typed by
   hand is text: without a choice the words are kept in the task and nothing starts. A
   side question chooses nobody and never reaches a terminal.
   Below the composer one sentence says what Send will do, and which commands the
   host runs after the report. It wraps and is never cut. Stop is absent until the
   host can do it.
5. **Side panel, 340 to 720px, closed at first.** The conversation keeps at least 360px. The
   left edge sets the width by pointer or arrow keys, and this device remembers it. Below
   1024px the panel lies on top.
   - *Changes*: a row per file with a mark for every place that changed, then the places of
     the chosen file, in pages of 100 lines. *Seen* folds a place away and goes to the
     next. It is the reader's own mark, kept on this device for this commit only; it is
     never sent and decides nothing. *Compare*, *Before* and *After* show the same place
     in three ways. The verdict is always about the whole candidate. Pressing a line
     number adds a counterexample there, and one with a file and line stands under it.
   - *Review*: *Host checks* and *Agent’s own report* are two parts with two names. A report
     never makes the host's part say passed. A result of an earlier commit or run says
     so. Then the counterexamples. If a file or line is not in the changes shown, it says so.
   - *Task*: acceptance, criteria, who can be asked, who worked on it.
   - *Terminal*: what it shows, read-only, per dispatch. A round that a newer one took over
     is marked *Earlier round*.
   - *Record*: what counts now, what is kept for the debrief, and the decisions in order, the
     owner's or all. Each decision says whether a device signed it. While the host
     has no enrolled device, the page says so above them.
   While a candidate waits, the verdict stands at the bottom of Changes and Review.
   When a check failed, Return is the main button.
6. **Bottom line, 26px.** Connection, terminal backend, running agents. Nothing is
   shown that is not measured.

Settings lists who holds a working copy, with *Release* where it is possible, and what
is in the recycle area, with source, time, size, path and *Empty now*, which asks first.

## Phone

Three places at the bottom: Tasks, Search, Settings. Tasks has the same three groups. A task
opens as the same transcript with its line at the top and the composer at the bottom, and the
side panel as a full page. A verdict is possible only with the counterexamples on screen.

## States

Every view has: nothing yet, loading, offline with the last data, and failed.
The first screen without tasks is the composer, not an empty table.
