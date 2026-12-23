// Building stored IDs from other IDs (component prefix + node id, group + port, ...). ID_PATTERN allows 64 characters,
// so a copy of a copy, or a component with a long name, used to produce an ID the document validator refuses.
import { fnv1a32Utf8 } from '../runtime/random.ts';

/** Longest stored ID (the model's ID_PATTERN): nodes, connections, graphs and knobs. */
export const MAX_ID_LENGTH = 64;
/** Node IDs stay 3 shorter: their random stream is stored as `rs-<node id>`, which has to be a valid ID as well. */
export const MAX_NODE_ID_LENGTH = 61;

/**
 * `id` unchanged when it fits, otherwise its start and end around a hash of the whole text. The end is kept because
 * endings carry meaning (componentAnchors.ts finds "-source" / "-target" anchors by theirs).
 */
export function fitId(id: string, max = MAX_NODE_ID_LENGTH): string {
  if (id.length <= max) return id;
  const hash = fnv1a32Utf8(id).toString(16).padStart(8, '0'), room = max - hash.length - 2, tail = Math.floor(room * 0.45);
  return `${id.slice(0, room - tail)}-${hash}-${id.slice(-tail)}`;
}

/** `base` (shortened to fit), or the first free `base-2`, `base-3`, ... Adds the result to `taken`. */
export function freshStoredId(base: string, taken: Set<string>, max = MAX_NODE_ID_LENGTH): string {
  let id = fitId(base, max);
  for (let i = 2; taken.has(id); i++) id = fitId(`${base}-${i}`, max);
  taken.add(id);
  return id;
}
