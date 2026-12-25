# Connect your own AI (MCP in the browser)

Your AI app (Claude, Cursor, VS Code, Codex...) builds effects in the VFX Studio tab while you watch. No account, key or code.

1. Press **Connect AI** in the editor's top bar and add VFX Studio to your AI app, once. For Claude Code that is one line:

   ```
   claude mcp add -s user vfx-studio npx https://demo.xpo.dev/avi/vfx-tool/mcp.tgz
   ```
2. Ask for an effect: "Make a blue fireball in VFX Studio".
3. The editor opens by itself. If the browser asks whether the site may reach apps on this computer, press **Allow**.

Every change the AI makes is one undo step, and an effect that was open is kept in Projects before another one replaces it.
Exports are saved in a `vfx-studio` folder in the project the AI works in, else in Downloads. Rendering is faster while the tab
is visible. Needs Node.js 20 or newer (not for Claude Desktop) and Chrome, Edge or Firefox; Safari does not let a site reach a
program on the same computer.

## How it works

```
AI app  <- MCP over stdio ->  helper (mcp.tgz, started by npx)  <- http on 127.0.0.1 ->  editor tab, where the tools run
```

- The first tool call makes the helper listen on a random port, only on this computer, and open the editor with
  `#agent=<port>.<key>`. The key is new on every start, and browsers never send the part after `#` to a site.
- The tab keeps one request open to hear calls and posts each answer (`src/agent/link.ts`, messages in `src/agent/protocol.ts`).
- The helper answers only that key, from the editor's own site (Origin), at 127.0.0.1 (Host, against a domain pointed at this computer).
- The helper only opens the page and reads and writes files; the tab cannot ask for one: only the path the AI app
  named is read. Reading is limited to pictures, models and effect files. Writing is limited to the chosen folder and the file types exports contain
  (`mcp/bridge/files.ts`).
- The tab sends its own list of tools when it connects, so an installed helper needs no update when the site gets new tools.

## Files

| Part | Where |
|---|---|
| Tools shared with the project's own MCP server | `src/agent/documentTools.ts`, `guide.ts`, `pictures.ts`, `attachAsset.ts` |
| Tools as the tab offers them, and their browser work | `src/agent/editorTools.ts`, `editorWork.ts` |
| The tab's side of the link | `src/agent/link.ts`, `useAgentLink.ts` |
| Connect AI window and install lines | `src/editor/ConnectAiDialog.tsx`, `src/agent/install.ts` |
| Helper | `mcp/bridge/` |
| Packages (`mcp.tgz`, `vfx-studio.mcpb`) | `tools/build-bridge.mjs`, part of `npm run build` |

## Checking a change

```
node --experimental-strip-types --test tests/connect-ai.test.ts
npm run helper -- work/bridge
node tools/connect-ai-check.mjs
```

The last one plays an AI app against the dev server in a headless Chrome. Give it a page and an `mcp.tgz` address to check a
build the way people install it. `VFX_STUDIO_URL`, `VFX_STUDIO_FOLDER` and `VFX_STUDIO_BROWSER` change the helper's page,
save folder and browser.
