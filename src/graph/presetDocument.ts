// A ready-made component as an effect of its own: what the Library opens and what its moving picture shows.
import type { EffectDocumentV2 } from '../model/types.ts';
import { insertComponent, type ComponentTemplate } from './components.ts';
import { createBlankDocument } from './fixtures.ts';

export function presetDocument(t: ComponentTemplate, id: string): EffectDocumentV2 {
  const { doc } = insertComponent({ ...createBlankDocument(), name: t.label }, t, undefined, { group: true });
  return { ...doc, name: t.label, id };
}
