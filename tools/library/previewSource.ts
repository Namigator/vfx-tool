// Which effect a Library picture was drawn from, as a short hash.
import { createHash } from 'node:crypto';
import type { PreviewGrid } from '../../src/community/share.ts';
import type { ComponentTemplate } from '../../src/graph/components.ts';
import { presetDocument } from '../../src/graph/presetDocument.ts';

export type LibraryPreviews = Record<string, { grid: PreviewGrid; source: string }>;

export const previewSource = (t: ComponentTemplate): string =>
  createHash('sha256').update(JSON.stringify(presetDocument(t, `preset-${t.id}`))).digest('hex').slice(0, 16);
