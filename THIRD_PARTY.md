# Third-party notices

## Up.computer

The local results panel adapts ArtifactRow, ArtifactPill, ArtifactsPanel and
VersionHistory from [Up.computer](https://github.com/krl-gr/upcomputer/tree/c9b87f679c9eb75456a23079f47e33cafdd9ef6b/packages/tasks-web/src/artifacts/ui).
Copyright (c) 2026 T3 Tools Inc. and Kirill Gurianov. MIT license included at
`desktop/resources/licenses/upcomputer-MIT.txt`.

## Lucide 0.468.0

`web/icons.mjs` holds the geometry of some Lucide icons. https://lucide.dev

ISC License

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of
Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

## Terminal themes

The files in `themes/` hold the colours of Catppuccin, Flexoki, Kanagawa Paper and vim-taste, all MIT. The source of each file, the copyright lines and the licence are in
[themes/README.md](themes/README.md).

## Orca

`desktop/` started from the source of Orca, https://github.com/stablyai/orca, at commit
`22503eda3960c0abc761d81365f34b9e85187940` (21 December 2026).

MIT License, Copyright (c) 2026 Lovecast Inc. The full text, as it came with that commit, is in
[desktop/LICENSE](desktop/LICENSE).

It is the source of the window's pages (`desktop/src/renderer`), of the shared types and rules
(`desktop/src/shared`), of the desktop backend (`desktop/src/main`, `desktop/src/preload`), of the command
line tool (`desktop/src/cli`), of the native helpers (`desktop/native`) and of the build settings and
resources beside them. What was done to it since:

- Left out: the phone app, the hosted services except three packages of data shapes in
  `desktop/cloud/packages`, the CI workflows, and most of the end-to-end tests and documents.
- Renamed: product name, identifiers, file names, environment variables and addresses are Murcott's,
  and unit test files end in `.spec` in place of `.test`.
- Changed: Murcott rewrites these files as its own needs ask, most of all the pages, and adds files.

Murcott is developed on its own, apart from that project.

In Murcott.app the page in `desktop/out/window` is built from this source, and so are the bundles in
`core/repo/lib`, `core/rooms/lib`, `core/session/lib` and `core/settings/lib`. The `THIRD-PARTY.md` beside
the bundles also names the packages inside them.

The layout, density and colour values of the older page in `web/` follow Orca's published style guide,
under the same licence and copyright. The faces of the agents there are Murcott's own.

## Alma

The board service, placement and task rules in `core/board/lib/board.generated.mjs`
are built from `electron/board/{board,issues,place,project,projects}.ts` in
[Alma](https://github.com/yetone/alma/tree/58fc18ed5bec98a74d9150f26079643c634d3f61).
The desktop board and the switch between conversations and projects adapt the native
`bd_page.go`, `bd_api.go` and workspace sidebar to the React window. The local
adapter reports write errors, runs only on confirmation and uses Murcott's Herdr Core.
The loader, activity rail, read failure and offline context in Bots use Orca's
`src/renderer/src/components/bots/items` from 605bf6a5aa8f681e9bbca1fa9cbd8aaf08fe4acc.

`core/agent/earlier.mjs`, `core/agent/earlier-resume.mjs` and `core/agent/said.mjs` are adapted from Alma.
The welcome and permission steps adapt Alma's native onboarding and settings permission pages.
The intro uses Murcott's local artwork and notification chime, without the upstream video or music.
The desktop bot face artwork, picker and role presets adapt Alma's
`desktop-native/internal/app/bots_avatar.go`, `server-go/internal/bots/registry.go` and
`server-go/internal/bots/bots_locale.go`.
MIT License, Copyright (c) 2025-2026 yetone. The full text is in
[core/agent/LICENSE-alma](core/agent/LICENSE-alma).

## herdr-core

Murcott.app carries the program `herdr-core` in `Contents/Resources/bin`. It is a separate project,
https://github.com/herdrdev/herdr-core, and its source is not in this repository. Apache License 2.0. The
full text is in [shell/window/app/herdr-core.LICENSE](shell/window/app/herdr-core.LICENSE), and in the app
beside the program as `herdr-core.LICENSE`. Its README says that `hc --licenses` prints the licences of
the software inside it.

## heic-to 1.6.7

The page converts HEIC photos with heic-to, https://github.com/hoppergee/heic-to, which contains libheif
(https://github.com/strukturag/libheif) and libde265 (https://github.com/strukturag/libde265). GNU Lesser
General Public License 3.0. The notice and the full texts of the LGPL and the GPL are in
[desktop/resources/licenses/heic-to](desktop/resources/licenses/heic-to). In the app the library is a file
of its own, `heic-to-*.js` in `Contents/Resources/app/desktop/out/window/assets`, and can be replaced with
a changed build.

## hosted-git-info 9.0.3

`core/repo/remote-file-url.mjs` and `desktop/src/main/git/remotes/hosted-remote-url.ts` recognise the
addresses of GitHub, GitLab and Bitbucket remotes and build links to a file there the way hosted-git-info does,
https://github.com/npm/hosted-git-info. ISC License, Copyright (c) 2015, Rebecca Turner. The full text is in
[core/repo/LICENSE-hosted-git-info](core/repo/LICENSE-hosted-git-info).

## ripgrep

Murcott.app carries the program `rg` in `Contents/Resources/bin`, from the package
`@vscode/ripgrep-universal`. The licence of that package is beside it as `rg.LICENSE`. The licences of
ripgrep (MIT or Unlicense) and of what is built into it are in
[desktop/resources/licenses/ripgrep](desktop/resources/licenses/ripgrep).

## Smaller parts of desktop/

- emojibase-data, MIT, Copyright (c) 2017-2019 Miles Johnson:
  [licence](desktop/resources/licenses/emojibase-data/LICENSE)
- The emoji names of GitLab, MIT, Copyright (c) 2021 GitLab B.V.:
  [licence](desktop/resources/licenses/gitlab-emoji-names/LICENSE)
- shadcn/ui, MIT, Copyright (c) 2023 shadcn: [licence](desktop/resources/licenses/shadcn/LICENSE-MIT)
- Geist 1.802, the typeface of the pages (`desktop/src/renderer/src/assets/fonts/Geist-Variable.woff2`),
  https://github.com/vercel/geist-font, SIL Open Font License 1.1, Copyright 2024 The Geist Project Authors:
  [licence](desktop/resources/licenses/geist/OFL.txt)
- SCOWL word lists, Copyright 2000-2018 by Kevin Atkinson and others:
  [licence](desktop/resources/licenses/scowl/Copyright)

## Zan

The cat of the first run and the way that page moves are ported from Zan
(https://github.com/AFK-surf/zan, commit 6fd327faec4fa6beaadf3aa7e13a05df7b8f32b7):
`site/public/cat.js` and `ui/packages/zan_shell/src/onboarding*`. They are in
`desktop/src/renderer/src/components/murcott-identity/`; each file ported says so at its top.
No icon, picture or name of Zan is included in the product.

The native macOS backdrop uses Invar’s `packages/host/native/apple_backdrop_warp.h`
and `apple_overlay_panel.h` (adapted to stay on Murcott's Space) in `shell/window/opening/` from
https://github.com/AFK-surf/invar, commit e4776e7455cb6858bd04a418a319931f2aa8a0e0.
The following notice covers both projects.

MIT License

Copyright (c) 2026 AFK-surf contributors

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
