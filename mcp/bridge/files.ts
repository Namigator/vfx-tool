// Files between the user's disk and the editor tab. The tab never names a place on disk: it gets the bytes of the one file
// the AI app asked to import, and what it returns lands inside one folder.
import { accessSync, constants, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, parse, relative, resolve } from 'node:path';
import type { FileIn, FileOut } from '../../src/agent/protocol.ts';

const READABLE = new Set(['.png', '.jpg', '.jpeg', '.webp', '.glb', '.json', '.vfxpack']);
const WRITABLE = new Set(['.png', '.json', '.zip', '.gif', '.mp4', '.webm', '.vfxpack', '.rbxmx', '.md', '.tscn', '.gd', '.gdshader', '.tres', '.obj', '.mtl', '.webp', '.jpg', '.jpeg', '.wav', '.txt', '.glb']);
const MAX_READ = 64 * 1024 * 1024;

export function readFile(path: string): FileIn {
  const full = resolve(path);
  if (!READABLE.has(extname(full).toLowerCase())) throw new Error(`Only these files can be imported: ${[...READABLE].join(' ')}`);
  if (!existsSync(full) || !statSync(full).isFile()) throw new Error(`No file at ${full}.`);
  if (statSync(full).size > MAX_READ) throw new Error(`${full} is larger than 64 MiB.`);
  return { name: basename(full), base64: readFileSync(full).toString('base64') };
}

/** Where files go when no folder is given: the project the AI app runs in, else Downloads (desktop apps start in system folders). */
export function defaultFolder(cwd = process.cwd(), home = homedir()): string {
  const system = [process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA, process.env.APPDATA, '/Applications', '/usr', '/opt', '/System'].filter((p): p is string => !!p);
  const inside = (dir: string) => { const r = relative(dir, cwd); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };
  let usable = resolve(cwd) !== resolve(home) && resolve(cwd) !== parse(resolve(cwd)).root && !system.some(inside);
  if (usable) try { accessSync(cwd, constants.W_OK); } catch { usable = false; }
  return join(usable ? cwd : join(home, 'Downloads'), 'vfx-studio');
}

/** Saves what a tool returned and gives the full paths. All names are checked before anything is written. */
export function saveFiles(files: FileOut[], folder: string): string[] {
  const root = resolve(folder);
  const targets = files.map(f => {
    const parts = f.path.split('/');
    if (parts.some(p => p === '' || p === '.' || p === '..' || /[\\:*?"<>|\0]/.test(p)) || !WRITABLE.has(extname(f.path).toLowerCase())) throw new Error(`The editor returned a file name that is not allowed: ${JSON.stringify(f.path)}`);
    return join(root, ...parts);
  });
  targets.forEach((t, i) => { mkdirSync(dirname(t), { recursive: true }); writeFileSync(t, Buffer.from(files[i].base64, 'base64')); });
  return targets;
}
