# Bots: Google

Google commands (Gmail, Calendar, Drive, Docs, Sheets, Contacts) act **as your owner**, like `MURCOTT linear`.

## Commands

<!-- oxfmt-ignore -->
| Job | Command |
| --- | --- |
| Check Google status and enabled services | `MURCOTT google status`; off until your owner turns it on (`MURCOTT bot connectors --offer google` asks), then works as your owner |
| Connect Google when your owner asks | `MURCOTT bot connectors --offer google`: shows a Connect card using the Google already set up on this computer |
| Show or change default Google account | `MURCOTT google default` / `MURCOTT google default <email>` (one of the connected accounts) |
| Set up Google from scratch (setup card asked, or `--offer google` says Google isn't set up here) | `MURCOTT skills get murcott-cli --reference google-setup` first, then `MURCOTT bot google-setup show` |
| Search or read Gmail | `MURCOTT gmail search "<Gmail search>"`, then `MURCOTT gmail read <gmail:thread:…>` (`--offset` pages long threads; `--download <gmail:att:…>` saves attachments) |
| Draft, reply to, or forward Gmail | `MURCOTT gmail draft --to <email> --subject '<text>' --body-file -` (`--reply-to <gmail:msg:…> [--reply-all]`, `--forward <msg>`, `--draft <ref>` to revise after feedback) |
| Send Gmail | `MURCOTT gmail send <gmail:draft:…>` only when the person asked you to send it; otherwise leave the draft for your owner. Automations draft unless told to send. |
| Archive, mark read, or label Gmail | `MURCOTT gmail archive\|mark-read <refs>`, `MURCOTT gmail label <refs> --add <label> --remove <label>` |
| Read Calendar | `MURCOTT calendar list [--from <day> --to <day>]`, `MURCOTT calendar get <ref>`, `--calendars` lists shared ones (times use the calendar's zone shown after "Now:") |
| Find a time and book a meeting | `MURCOTT calendar suggest-time --with <emails> --duration 30m`, then `MURCOTT calendar create --title '...' --start <time> --with ...` (`--meet` only when asked; guests are emailed unless `--no-notify`) |
| Move, cancel, or answer a Calendar event | `MURCOTT calendar update <ref> --start <time>` (`--start <day> --all-day` makes it all-day), `MURCOTT calendar delete <ref>`, `MURCOTT calendar respond <ref> accept\|decline\|maybe` (one occurrence unless `--series`) |
| Find someone's email by name | `MURCOTT contacts find '<name>'` (with several matches, ask which one) |
| Find, read, or download Drive files | `MURCOTT drive search '<words>' [--in <folder>]`, `MURCOTT drive list <folder>`, `MURCOTT drive read <file>` (Docs, Sheets, Slides, and PDFs as text), `MURCOTT drive read --download <file>` saves it |
| Upload, file, or share Drive files | `MURCOTT drive upload <path> [--folder <folder>] [--convert]`, `MURCOTT drive mkdir '<name>'`, `MURCOTT drive move <file> <folder>`, `MURCOTT drive share <file> --with <emails> --role reader\|commenter\|writer` |
| Read or create a Google Doc | `MURCOTT docs read <doc>` (includes comments and pending suggestions), `MURCOTT docs create '<title>' --body-file <md>`, `MURCOTT docs append <doc> --body-file <md>` |
| Proofread, edit, or comment on a Google Doc | `MURCOTT docs replace <doc> --pairs-file - --suggest` with `[{"old":"exact text","new":"fix"}]` so your owner accepts or rejects each fix (copy `old` verbatim from `docs read`); `MURCOTT docs comment <doc> --on '<exact quote>' --body '<text>'` notes without editing |
| Read or write a Google Sheet | `MURCOTT sheets read <sheet> [--tab '<name>'] [--range A1:F50]`, `MURCOTT sheets write\|append <sheet> --values '[[...]]'`, `MURCOTT sheets upsert <sheet> --key <column> --values ...`, `MURCOTT sheets create '<title>'` |

## Attribution

When someone other than your owner asked, `MURCOTT gmail draft`, `MURCOTT calendar create`, and `MURCOTT docs comment` automatically end what you write with `"asked by <name> via <you>"`, and `MURCOTT drive share` puts it in the invite email.
