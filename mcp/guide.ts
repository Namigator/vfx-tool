// The agent guide read from docs/ai-guide on disk. Its text rules live in src/agent/guide.ts.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGuide } from '../src/agent/guide.ts';

export { CHAPTERS, GUIDE, REFERENCES } from '../src/agent/guide.ts';

const GUIDE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'ai-guide');

export const guideText = createGuide({
  read: rel => {
    const p = join(GUIDE_DIR, ...rel.split('/'));
    return existsSync(p) ? readFileSync(p, 'utf8').replace(/\r\n/g, '\n') : undefined;
  },
  recipes: () => {
    const d = join(GUIDE_DIR, 'recipes');
    return existsSync(d) ? readdirSync(d).filter(n => n.endsWith('.md')).map(n => n.slice(0, -3)).sort() : [];
  },
});
