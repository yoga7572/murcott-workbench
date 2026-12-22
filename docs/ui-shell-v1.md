# Interface shell v1

The page is a place to work with agents. Conversation comes first; the audit
trail supports it. The layout, density and quiet monochrome look follow Orca
(MIT, `reference/orca/docs/STYLEGUIDE.md`). Murcott keeps its own name, mark and
its evidence step. Do not copy Orca's name, logo or mascots. Any copied code or
icon keeps its MIT notice in `THIRD_PARTY.md`.

## Look

- Dark and light, following the device, with a device-local override.
- Dark: canvas `#0a0a0a`, raised `#171717`, side `#2a2a2a`, current row `#353535`,
  text `#f0f0f0`, secondary `#acacac`, line `rgb(255 255 255 / .07)`.
- Light: canvas `#fff`, side `#f5f5f5`, current row `#eaeaea`, text `#0a0a0a`,
  secondary `#696969`, line `#e5e5e5`.
- Colour marks state only: orange needs you, yellow works, green passed, red
  failed, blue unread. The one main button in a view is text-on-background inverted.
  It is, in this order: the verdict in Review, the verdict on the card in the chat,
  the next step of a dispatch, or Send. A button that waits for words is not inverted.
- 13px reading text and rows, 12px secondary, 11px captions. Rows are 28-32px on
  a pointer device, 44px on touch. Radius 10, 8, 6. No card inside a card.
- Icons are inline SVG at 16px with a text label or an accessible name.

## Desktop

1. **Left, 250px.** Search, New task (both with a shortcut). *Needs you* with a
   count, listing the items themselves. Every seat that waits has a row, and choosing it
   opens that dispatch. *Agents*: avatar, name, last line of
   activity, age, a small moving mark while working. *Project*: tasks with stage
   mark and age. Settings at the bottom.
2. **Centre.** A tab per open task. The transcript is a 720px column: the
   owner's words in a quiet bubble on the right; the agent's words as plain text
   under its avatar with "Working 27s"; each tool call is one line with an icon
   and result mark, opened by a click; consecutive calls fold into "Ran 5
   commands". Dispatch, receipt, candidate, counterexample and verdict are
   one-line events in the same stream, in time order. A candidate that waits
   for the owner is a card, with its two actions. The host's own run of the checks
   is a card too: the commit it ran on, and one line per command with its exit code
   and time, opened for the end of the output and its hash.
3. **Composer**, always at the bottom of the column. Agent picker inside it.
   With no task open it says what will happen: writing and sending starts a new
   task with that agent. Stop is absent until the host can do it.
   Below the composer one sentence says where the words will go. It wraps and is
   never cut: a side question stays a side question after sending.
4. **Chat / Terminal** switch at the top right of the centre, for the same dispatch.
5. **Right, 330px, can be closed.** Tabs: Review (diff, counterexamples,
   verdict), Task (acceptance, dispatches, details), Docs.
   Changes open beside the chat, in the centre, when more width is needed. A bar
   between them sets the share by pointer or arrow keys, and this device
   remembers it. Review then lists the files only. The chat keeps at least 330px
   and the changes 340px. Where both do not fit, the changes take the centre
   until they are closed.
   Code is coloured by language. A counterexample with a file and line is shown
   under that line; choosing it in Review goes there. Pressing a line number adds
   one. If its file or line is not in the changes shown, Review says so.
   *Host checks* and *Agent's own report* are two parts with two names. A report
   never makes the host's part say passed. When a check failed, Return is the main
   button. A result of an earlier commit or an earlier run says so.
   In a narrow window the panel lies on top, so it closes when the changes open.
   Before work is handed over the page lists the commands the host will run after the
   report. A line at the top says what is missing, with the command that repairs it.
   Settings lists who holds a working copy, with *Release* where it is possible, and what
   is in the recycle area, with source, time, size, path and *Empty now*, which asks first.
   A terminal of a round that a newer one took over is marked *Earlier round*.
6. **Bottom line, 26px.** Connection, terminal backend, running agents. Later:
   account usage. Nothing is shown that is not measured.

## Phone

Four places: Needs you, Agents, Tasks, Settings. A task opens as the same
transcript with the composer at the bottom, and Review as a full page. A verdict
is possible only with the counterexamples on screen.

## States

Every view has: nothing yet, loading, offline with the last data, and failed.
The first screen without tasks is the composer, not an empty table.
