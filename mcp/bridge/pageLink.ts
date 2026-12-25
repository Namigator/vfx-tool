// The helper's side of the link to the open editor tab: a small HTTP server on 127.0.0.1 that only the editor's own site,
// holding this run's key, can use. The tab GETs /link (a stream of HelperMessage lines) and POSTs EditorMessages to it.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { agentHash, type CallResult, type EditorMessage, type FileIn, type HelperMessage, type ToolInfo } from '../../src/agent/protocol.ts';

/** A sprite sheet or an engine folder comes back in one message. */
const MAX_BODY = 256 * 1024 * 1024;
const PING_MS = 15_000;

export type PageLinkOptions = {
  /** The editor's address. */
  page: string;
  /** Name of the AI app, shown in the editor. */
  app(): string;
  onTools?(tools: ToolInfo[]): void;
};

export class PageLink {
  readonly #o: PageLinkOptions;
  readonly #key = randomBytes(24).toString('base64url');
  readonly #origin: string;
  #server: Server | null = null;
  #stream: ServerResponse | null = null;
  #ready = false;
  #waiting = new Set<() => void>();
  #calls = new Map<number, { resolve(r: CallResult): void; reject(e: Error): void }>();
  #nextId = 1;

  constructor(o: PageLinkOptions) { this.#o = o; this.#origin = new URL(o.page).origin; }

  get connected(): boolean { return this.#ready; }

  /** The link that opens the editor and connects it. Starts listening on first use. */
  async url(): Promise<string> {
    if (!this.#server) {
      const server = createServer((req, res) => { this.#handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(400); res.end(); }); });
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
      this.#server = server;
    }
    // Browsers may keep the plain page for a day; with ?ai they cannot show a copy from before it knew this link.
    return `${this.#o.page}?ai=1${agentHash((this.#server.address() as AddressInfo).port, this.#key)}`;
  }

  /** True once a tab is connected, false after ms without one. */
  waitForPage(ms: number): Promise<boolean> {
    if (this.#ready) return Promise.resolve(true);
    return new Promise(resolve => {
      const done = () => { clearTimeout(timer); this.#waiting.delete(done); resolve(this.#ready); };
      const timer = setTimeout(done, ms);
      this.#waiting.add(done);
    });
  }

  call(name: string, args: Record<string, unknown>, file?: FileIn): Promise<CallResult> {
    if (!this.#ready) return Promise.reject(new Error('The VFX Studio tab is not connected.'));
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#calls.set(id, { resolve, reject });
      this.#send({ type: 'call', id, name, args, ...(file ? { file } : {}) });
    });
  }

  close(): void { this.#stream?.end(); this.#server?.close(); this.#server?.closeAllConnections(); }

  #send(m: HelperMessage): void { this.#stream?.write(`${JSON.stringify(m)}\n`); }

  #allowed(req: IncomingMessage): boolean {
    // Host: a web page that points its own domain name at 127.0.0.1 still sends that name. Origin: only the editor's site.
    if (req.headers.host !== `127.0.0.1:${(this.#server!.address() as AddressInfo).port}` || req.headers.origin !== this.#origin) return false;
    if (req.method === 'OPTIONS') return true;
    const given = Buffer.from(req.headers.authorization ?? ''), want = Buffer.from(`Bearer ${this.#key}`);
    return given.length === want.length && timingSafeEqual(given, want);
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.url !== '/link' || !this.#allowed(req)) { res.writeHead(403).end(); return; }
    res.setHeader('Access-Control-Allow-Origin', this.#origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Private-Network': 'true', 'Access-Control-Max-Age': '600' }).end();
    } else if (req.method === 'GET') this.#open(res);
    else if (req.method === 'POST') {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const c of req) { size += (c as Buffer).length; if (size > MAX_BODY) { res.writeHead(413).end(); req.destroy(); return; } chunks.push(c as Buffer); }
      this.#receive(JSON.parse(Buffer.concat(chunks).toString('utf8')) as EditorMessage);
      res.writeHead(204).end();
    } else res.writeHead(405).end();
  }

  /** The newest tab wins; the one before is told so and stops trying. */
  #open(res: ServerResponse): void {
    if (this.#stream) { this.#send({ type: 'replaced' }); this.#stream.end(); this.#drop(); }
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    this.#stream = res;
    this.#send({ type: 'welcome', app: this.#o.app() });
    const ping = setInterval(() => this.#send({ type: 'ping' }), PING_MS);
    res.on('close', () => { clearInterval(ping); if (this.#stream === res) this.#drop(); });
  }

  #drop(): void {
    this.#stream = null;
    this.#ready = false;
    for (const c of this.#calls.values()) c.reject(new Error('The VFX Studio tab was closed or reloaded before it answered. Look at the effect (vfx_get_document) before repeating the change.'));
    this.#calls.clear();
  }

  #receive(m: EditorMessage): void {
    if (m.type === 'hello') {
      if (!this.#stream) return;
      this.#ready = true;
      this.#o.onTools?.(m.tools);
      for (const w of [...this.#waiting]) w();
    } else if (m.type === 'result') {
      this.#calls.get(m.id)?.resolve(m.result);
      this.#calls.delete(m.id);
    }
  }
}
