# Bot items

The state folder has a separate bot-items.sqlite, opened by the host through the
bundled item store. Its rules, rows, wire schemas and grouping stay in that bundle.
The registry keeps the owner's seen cursor in bots.sqlite; notices name changed
items and carry current Needs you counts.

A member can add and read its own items through the member door; its request id is
the item's uid. An add from a room keeps the home chat and records the room in the made event. The owner can read items, change
status, snooze and mark the panel opened. Comments and reassignment are refused
until they can reach the bot. Activity marks and mail delivery are not implemented.
An unavailable file is left in place and item methods refuse; the host still starts.
