# Terminal themes

The colours a terminal can be drawn in. Each file is one theme and its name is the name shown under
Settings, Appearance, Terminal themes. `Flexoki Light` and `Catppuccin Mocha` are the defaults for the
light and the dark window.

The format is the one Ghostty uses for its themes: one `key = value` on a line, `#` begins a comment.
A theme needs `background`, `foreground` and `palette = 0=…` to `palette = 15=…`. `cursor-color`,
`cursor-text`, `selection-background` and `selection-foreground` may be left out. Other keys are skipped.

Your own files go into the `themes` folder of your Murcott state folder; Settings shows where it is. A
file there wins over one of the same name here. `node tools/add-themes.mjs <folder>` copies a folder of
them.

## Where the colours come from

Only themes whose licence is known are kept here. Leave a theme out when it is not.

| File | Colours from | Licence | What was compared |
|---|---|---|---|
| Catppuccin Latte | [catppuccin/palette](https://github.com/catppuccin/palette) | MIT, © 2021 Catppuccin | The same values as `ghostty/Catppuccin Latte` in [iTerm2-Color-Schemes](https://github.com/mbadolato/iTerm2-Color-Schemes), whose `licenses.yml` names this source |
| Catppuccin Mocha | [catppuccin/palette](https://github.com/catppuccin/palette) | MIT, © 2021 Catppuccin | The same values as `ghostty/Catppuccin Mocha` there |
| Flexoki Light | [kepano/flexoki](https://github.com/kepano/flexoki) | MIT, © 2023 Steph Ango | Every value is in the palette table of its README; which one stands for which of the sixteen terminal colours was chosen for this file |
| Kanagawa Paper Canvas | [thesimonho/kanagawa-paper](https://github.com/thesimonho/kanagawa-paper) | MIT, © 2021 Tommaso Laurenzi, © 2022 Gleb Buzin, © 2024 Simon Ho | The same values as `extras/ghostty/kanagawa-paper-canvas` at commit `fe00888`; its divider colour is left out |
| Taste | [jordwalke/vim-taste](https://github.com/jordwalke/vim-taste) | MIT, © 2016 Ramzi Akremi | `terminals/kitty.conf`; the cursor is Kitty's default, which that file leaves as it is |

## MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
