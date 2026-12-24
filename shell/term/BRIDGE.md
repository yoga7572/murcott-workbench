# `murcott-term bridge`

One process carries any number of terminal streams between a host (the Node
side is `core/terminal/attach.mjs`) and one Core. Starting, listing and killing
terminals does not go through here.

    murcott-term --socket PATH bridge

Standard input and output carry the Core's own frame, nothing else:
`[channel u32 LE][kind u8][len u32 LE][payload]`, payload at most 16 MiB.
The host picks the channel: any number from 1, each higher than the last one it
opened, never used twice.

| kind | name | direction | payload |
|---|---|---|---|
| 16 | OPEN | host → bridge | `{"terminal":"t7","created_ms":N,"cols":80,"rows":24,"history":1000,"display":{"fg":"#2e3434","bg":"#ffffff","cursor":"#2e3434"}}`; `display` may be left out |
| 17 | OPENED | bridge → host | `{}`; only now may the host send more than CLOSE |
| 18 | REFUSED | bridge → host | `{"kind":"not_found","message":"..."}`; the channel is over |
| 0 | DATA | both | terminal bytes: output to the host, typing to the program |
| 6 | AUTOMATIC_INPUT | host → bridge | replies the view's emulator made itself |
| 3 | RESIZE | host → bridge | cols u16 LE, rows u16 LE |
| 5 | FACTS | host → bridge | `{"fg":...,"bg":...,"cursor":...}`: the view's colors are these from now on |
| 1 | CREDIT | host → bridge | u32 LE: that many more bytes of output are drawn |
| 2 | CLOSE | host → bridge | empty: let go, the program keeps running |
| 2 | CLOSE | bridge → host | `{"reason":...}`; the channel is over |

**Opening.** `created_ms` is required; if the address belongs to another terminal
by now, the answer is REFUSED `replaced` and that terminal is not touched.
`kind` is the Core's own word (`not_found`, `finished`, ...) or `unreachable`,
`disconnected`, `timeout`, `protocol`, `invalid`. Every OPEN ends in exactly one
REFUSED or CLOSE from the bridge.

**Colors.** `#rrggbb`, each may be left out. The Core answers a program that asks
for them (OSC 10, 11, 12) with the last ones it was given, and tells a program that
subscribed to changes. A terminal nobody has given colors to is dark.

**Why a stream closed.** `detached`: the host let go. `ended`: the program is
over, with `exit_code` and `signal` (either may be null) and the Core's word in
`detail` (`exited`, `killed`, `server_stop`, ...). `lost`: the connection to the
Core broke or the Core gave the stream up; the program may well be running, and
opening it again is the way to find out.

**Output.** The first bytes repaint the current screen; nothing marks where that
ends. The Core sends 256 KiB beyond what CREDIT reported and then stops. A CLOSE
that says `ended` waits behind the remaining output, so it too needs CREDIT. A
view that falls more than 4 MiB behind gets a repaint in place of what it
missed: that is the Core's rule, and it means output is complete only for a view
that keeps up. CREDIT for more than was sent counts as what was sent.

**A slow host.** When the host does not read, the bridge waits; it drops nothing
and holds at most the 256 KiB of each stream. When the Core does not read, the
bridge stops reading standard input.

**The end.** When standard input ends, the bridge lets go of every stream and
exits; no program ends with it. The same holds when it is killed. When the Core
goes away, every stream closes as `lost`, the bridge stays, and the next OPEN
connects again. A frame that is not understood is ignored; a length above the
limit ends the bridge, since nothing after it can be trusted.
