// What the helper (mcp/bridge, on the user's computer) and the open editor tab say to each other. Both directions carry
// JSON over http://127.0.0.1:<port>/link: the tab GETs a stream with one HelperMessage per line and POSTs EditorMessages.
// Installed helpers are not updated with the site, so change these shapes only by adding to them.

/** A file the helper read from disk for a tool. */
export type FileIn = { name: string; base64: string };
/** A file the helper should save; path is relative, with forward slashes. */
export type FileOut = { path: string; base64: string };

export type ToolInfo = {
  name: string; description: string; inputSchema: Record<string, unknown>;
  /** Name of the argument holding a path: the helper reads that file and sends its bytes along. */
  reads?: string;
  /** The tool returns files: the helper adds a "folder" argument and saves them there, or in this part of its own folder. */
  saves?: string;
};

export type CallResult = { content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[]; isError?: boolean; files?: FileOut[] };

export type HelperMessage =
  | { type: 'welcome'; app: string }
  | { type: 'call'; id: number; name: string; args: Record<string, unknown>; file?: FileIn }
  | { type: 'replaced' }
  | { type: 'ping' };

export type EditorMessage =
  | { type: 'hello'; tools: ToolInfo[] }
  | { type: 'result'; id: number; result: CallResult };

/** The link that opens the editor and connects it: <page>#agent=<port>.<key>. The part after # never leaves the browser. */
export const agentHash = (port: number, key: string) => `#agent=${port}.${key}`;
export function parseAgentHash(hash: string): { port: number; key: string } | null {
  const m = /^#agent=(\d{4,5})\.([A-Za-z0-9_-]{20,100})$/.exec(hash), port = Number(m?.[1]);
  return m && port >= 1024 && port <= 65535 ? { port, key: m[2] } : null;
}
