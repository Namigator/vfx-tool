# The Community library

Effects people chose to share. Anyone can open them from the editor's **Library → Community** tab.

## Sharing an effect

1. Open the effect and press **Share** (top bar), or **Share yours** in the Community tab.
2. Fill in its name, your maker name and its type, and agree to the terms.
3. The editor saves a file and opens a GitHub page. Drop the file into the text box, wait for its link, press **Create**.

Sharing needs a free GitHub account. The editor itself uploads nothing.

## Terms (version 1)

- Anyone may use, change and ship the effect in their own projects, free or paid
  ([CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)).
- The maker's name is shown with it in the library, but nobody has to credit them.
- The maker made everything in it, or its licence lets them share it this way.
- The maker can ask for it to be removed from the library, but people who already have it may keep using it.

## For the owner: approving

Every shared effect is a GitHub issue whose title starts with `Share: `. A minute or two after it is made, a comment
appears with a preview and a **Try it in the editor** link.

| To | Do this on the issue |
|---|---|
| Put it in the library | Add the label `approved` |
| Refuse it | Close the issue |
| Remove it later | Add the label `take-down` |

Look at three things before approving: does it look like what its name says, is the name decent, and do the imported
files listed in the comment look like the maker's own work.

What gets approved is exactly what was checked: editing the issue afterwards changes nothing. An approved effect shows
up within about five minutes (GitHub keeps files cached that long).

A removed effect disappears from the library, but the branch's git history still holds the file. If it has to be gone
completely (a legal request, for example), the history of the `community` branch must be rewritten too.

## How it works

| Part | Where |
|---|---|
| The share file (`share.json`, `effect.vfxpack`, `preview.webp`) and its checks | `src/community/share.ts` |
| Reading the library, links | `src/community/library.ts` |
| Moving preview | `src/community/previewSheet.ts`, `previewFrames.ts`; played by `src/editor/SheetPlayer.tsx` |
| Editor | `src/editor/ShareDialog.tsx`, `CommunityTab.tsx`, `communityFiles.ts` |
| AI agents | `mcp/communityTools.ts` |
| Check, approve, refuse, remove | `.github/workflows/community.yml` runs `tools/community/run.ts` (steps), `store.ts` (files), `branch.ts` (git) |

The library is the `community` branch of the repository: `index.json`, `effects/<id>/` and `pending/<issue>/`. The
editor reads it straight from GitHub, so approving an effect needs no new release of the site. The branch and the two
labels are created by the first shared effect.

Limits: 10 MB per share file, 2 MB per preview, pictures and GLB models only.

To try another library in development, open the editor with `?community=<address of a folder with index.json>/`.
