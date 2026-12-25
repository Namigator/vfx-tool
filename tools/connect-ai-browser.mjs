// Test stand-in for the user's browser, used by connect-ai-check.mjs. The helper starts VFX_STUDIO_BROWSER (here: node) with
// the editor's link; NODE_OPTIONS loads this file into that node, which hands the link to a headless Chrome instead.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

// Node has already turned the link into a "file path" (C:\\...\\http:\\host\\page#agent=...): turn it back.
const [, scheme, rest] = /(https?):[\\/]+(.+)$/.exec(process.argv[1] ?? '') ?? [];
if (scheme) {
  const url = `${scheme}://${rest.replace(/\\/g, '/')}`;
  const chrome = ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
  spawn(chrome, ['--headless=new', `--remote-debugging-port=${process.env.CHECK_CDP}`, `--user-data-dir=${process.env.CHECK_PROFILE}`, '--no-first-run', '--no-default-browser-check', '--window-size=1400,900', ...(process.env.CHECK_CHROME_ARGS ?? '').split(' ').filter(Boolean), url], { stdio: 'ignore', detached: true }).unref();
  process.exit(0);
}
