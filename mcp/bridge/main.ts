// Entry of the helper people install ("Connect AI" in the editor; docs/connect-ai.md). Bundled into one file by
// tools/build-bridge.mjs, which puts tools.json beside it.
//   VFX_STUDIO_URL      another copy of the editor (default: the public site)
//   VFX_STUDIO_FOLDER   where exports go when the AI app names no folder
//   VFX_STUDIO_BROWSER  program to open the editor in instead of the default browser
import { readFileSync } from 'node:fs';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { ToolInfo } from '../../src/agent/protocol.ts';
import { createBridge } from './bridge.ts';
import { openBrowser } from './openBrowser.ts';

const { version, page, tools } = JSON.parse(readFileSync(new URL('./tools.json', import.meta.url), 'utf8')) as { version: string; page: string; tools: ToolInfo[] };
const bridge = createBridge({ tools, version, page: process.env.VFX_STUDIO_URL || page, folder: process.env.VFX_STUDIO_FOLDER || undefined, open: url => openBrowser(url) });

// The link's server would keep this process alive after the AI app has gone.
const stop = () => { bridge.close(); process.exit(0); };
process.stdin.on('end', stop);
process.stdin.on('close', stop);
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

await bridge.server.connect(new StdioServerTransport());
