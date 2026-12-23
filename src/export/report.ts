// Export reports: one item shape, how an engine takes over the shared format's items, and the folded markdown list.
export type ReportItem = { level: 'approximated' | 'dropped' | 'info'; item: string; message: string };
/** Settings some engines can draw and others cannot; an engine that draws one leaves its item out (sharedReport). */
export type SettingCode = 'depthTest' | 'groundFade' | 'spinOverLife' | 'forceGain' | 'shake' | 'opacityKeys';
export type SharedReportItem = ReportItem & {
  code?: SettingCode;
  /** The item is about Unreal only (its importer, Niagara modules); other engines write their own. */
  only?: 'unreal';
};

/** The shared format's items that hold for an engine drawing `handles`. */
export const sharedReport = (items: readonly SharedReportItem[], handles: readonly SettingCode[]): ReportItem[] =>
  items.filter(r => r.only !== 'unreal' && !(r.code && handles.includes(r.code))).map(({ level, item, message }) => ({ level, item, message }));

/** `## title` sections, dropped first, equal messages folded into one line naming every item. */
export function reportSections(items: readonly ReportItem[], titles: { dropped: string; approximated: string; info: string }): string[] {
  const lines: string[] = [];
  for (const level of ['dropped', 'approximated', 'info'] as const) {
    const folded = new Map<string, Set<string>>();
    for (const r of items) if (r.level === level) folded.set(r.message, (folded.get(r.message) ?? new Set()).add(r.item));
    if (!folded.size) continue;
    lines.push(`## ${titles[level]}`, '', ...[...folded].map(([m, where]) => `- ${m}${where.size === 1 && where.has('presentation') ? '' : ` (${[...where].join(', ')})`}`), '');
  }
  return lines;
}

/** For trails and lights with colour by path or colour over window. */
export const ONE_COLOR = 'One colour per path and layer: a hue that changes over the window exports as the hue it ends on; its brightness still changes.';
