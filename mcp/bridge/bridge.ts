// The MCP server people add to their AI app. It has no VFX logic: it lists the editor's tools, opens the editor tab when
// one is called, and passes the call on. An installed copy stays useful as the site changes, because the tab brings the
// current tool list with it.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { CallResult, ToolInfo } from '../../src/agent/protocol.ts';
import { PageLink } from './pageLink.ts';
import { join } from 'node:path';
import { defaultFolder, readFile, saveFiles } from './files.ts';

export type BridgeOptions = {
  /** Tools to list until a tab brings its own. */
  tools: ToolInfo[];
  page: string;
  version: string;
  open(url: string): void;
  folder?: string;
  /** How long a call waits for the tab. Below the 60 s after which many AI apps give up. */
  waitMs?: number;
};

const OPEN_TOOL = 'vfx_open_editor';
/** A tab that is only reloading comes back within this; opening a second one would be wrong. */
const RELOAD_MS = 8_000;
/** While the user is still answering the browser's question, a retry must not open yet another tab. */
const REOPEN_MS = 120_000;

const INSTRUCTIONS = `VFX Studio makes game effects (fire, lightning, spells, impacts) and exports them to Roblox, Godot, Unity and Unreal. You work on the effect the user sees live in their browser tab; the tab opens by itself on the first call.
Start from a ready-made part: vfx_list_components, then vfx_new_document { component }, then change its knobs (vfx_list_controls, vfx_set_control). Read vfx_guide topics "workflow" and "look" before building from nodes.
After changes run vfx_compile, then LOOK with vfx_contact_sheet before saying how it looks. The guide also mentions docId and project paths: ignore those here, there is one open effect.`;

const say = (text: string, isError = false): CallResult => ({ content: [{ type: 'text', text }], ...(isError ? { isError } : {}) });

export function createBridge(o: BridgeOptions): { server: Server; link: PageLink; close(): void } {
  let tools = o.tools, openedAt = -Infinity, droppedOnce = false;
  const server = new Server({ name: 'vfx-studio', version: o.version }, { capabilities: { tools: { listChanged: true } }, instructions: INSTRUCTIONS });
  const link = new PageLink({
    page: o.page,
    app: () => { const c = server.getClientVersion(); return c?.title ?? c?.name ?? 'Your AI app'; },
    onTools: next => {
      droppedOnce = true;
      if (JSON.stringify(next) === JSON.stringify(tools)) return;
      tools = next;
      void server.sendToolListChanged().catch(() => {});
    },
  });

  /** Makes sure a tab is connected. Returns '' or what to tell the user. */
  const ready = async (force = false): Promise<string> => {
    if (link.connected || (droppedOnce && await link.waitForPage(RELOAD_MS))) return '';
    const url = await link.url();
    if (force || Date.now() - openedAt > REOPEN_MS) { openedAt = Date.now(); o.open(url); }
    if (await link.waitForPage(o.waitMs ?? 45_000)) return '';
    return `VFX Studio is not connected yet. Tell the user:
1. Look at the browser tab that opened. If none did, open this link in Chrome, Edge or Firefox (Safari cannot connect): ${url}
2. If the browser asks to reach apps or devices on this computer or local network, press Allow.
Then try again.`;
  };

  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [
      { name: OPEN_TOOL, description: 'Open VFX Studio in the user\'s browser and connect to it. Every other tool does this by itself; use this one when the user asks to see the editor or closed the tab.', inputSchema: { type: 'object' as const, properties: {} } },
      ...tools.map(({ name, description, inputSchema, saves }) => ({
        name, description,
        inputSchema: (saves ? { ...inputSchema, properties: { ...(inputSchema.properties as object), folder: { type: 'string', description: `Absolute folder to save into, e.g. inside the user's game project. Default: vfx-studio/${saves} in the current project, else in Downloads.` } } } : inputSchema) as { type: 'object' },
      })),
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const run = async (): Promise<CallResult> => {
      const { folder, ...args } = { ...params.arguments } as Record<string, unknown>;
      const problem = await ready(params.name === OPEN_TOOL && !link.connected);
      if (problem) return say(problem, true);
      if (params.name === OPEN_TOOL) return say('VFX Studio is open in the browser and connected.');
      const tool = tools.find(t => t.name === params.name);
      if (!tool) return say(`Unknown tool "${params.name}".`, true);
      const path = tool.reads ? args[tool.reads] : undefined;
      const { files, ...result } = await link.call(tool.name, args, typeof path === 'string' ? readFile(path) : undefined);
      if (!files?.length) return result;
      const saved = saveFiles(files, typeof folder === 'string' && folder ? folder : join(o.folder ?? defaultFolder(), tool.saves ?? ''));
      return { ...result, content: [...result.content, { type: 'text', text: `Saved ${saved.length} file(s):\n${saved.slice(0, 20).join('\n')}${saved.length > 20 ? `\n… and ${saved.length - 20} more` : ''}` }] };
    };
    return await run().catch(e => say(e instanceof Error ? e.message : String(e), true)) as { content: CallResult['content']; isError?: boolean };
  });
  return { server, link, close: () => { link.close(); void server.close(); } };
}
