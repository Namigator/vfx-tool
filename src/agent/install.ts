// How to add the VFX Studio helper to each AI app: the one command, button or file the Connect AI window shows.
import { SITE_URL } from '../feedback.ts';

/** Built by tools/build-bridge.mjs beside the site's pages. */
export const HELPER_PACKAGE = new URL('mcp.tgz', SITE_URL).href;
export const HELPER_EXTENSION = new URL('vfx-studio.mcpb', SITE_URL).href;

export type InstallWay = { id: string; app: string; how: string; copy?: string; link?: { label: string; href: string; download?: boolean } };

/** Not "vfx": that is the server inside this project's own folder. */
const NAME = 'vfx-studio';

export function installWays(): InstallWay[] {
  // The typed line has no "--", "-y" or "cmd /c": PowerShell drops the first, which breaks the second, and Git Bash turns
  // /c into C:/. npx asks nothing when an app starts it, so -y is not missed.
  const line = `mcp add ${NAME} npx ${HELPER_PACKAGE}`, server = { command: 'npx', args: ['-y', HELPER_PACKAGE] };
  return [
    { id: 'claude-code', app: 'Claude Code', how: 'Run this once in a terminal:', copy: `claude mcp add -s user ${NAME} npx ${HELPER_PACKAGE}` },
    { id: 'claude-desktop', app: 'Claude Desktop', how: 'Download this file, open it, and press Install:', link: { label: 'Download for Claude Desktop', href: HELPER_EXTENSION, download: true } },
    { id: 'cursor', app: 'Cursor', how: 'Press this and confirm in Cursor:', link: { label: 'Add to Cursor', href: `cursor://anysphere.cursor-deeplink/mcp/install?name=${NAME}&config=${encodeURIComponent(btoa(JSON.stringify(server)))}` } },
    { id: 'vscode', app: 'VS Code', how: 'Press this and confirm in VS Code:', link: { label: 'Add to VS Code', href: `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: NAME, ...server }))}` } },
    { id: 'codex', app: 'Codex', how: 'Run this once in a terminal:', copy: `codex ${line}` },
    { id: 'other', app: 'Other', how: 'Add this to your app\'s MCP settings:', copy: JSON.stringify({ mcpServers: { [NAME]: server } }, null, 2) },
  ];
}
