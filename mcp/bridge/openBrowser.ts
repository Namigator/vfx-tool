// Opens a web address in the user's default browser, or in the program named by VFX_STUDIO_BROWSER.
import { spawn } from 'node:child_process';

export function openBrowser(url: string, chosen = process.env.VFX_STUDIO_BROWSER): void {
  // rundll32 rather than "start": it takes the address as it is, with no shell to quote for.
  const [command, args] = chosen ? [chosen, [url]] : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const p = spawn(command, args, { stdio: 'ignore', detached: true });
  p.on('error', () => { /* no browser here (SSH, container): the tool's reply carries the link */ });
  p.unref();
}
