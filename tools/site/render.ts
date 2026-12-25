// Turns the site's pages (pages.ts) into HTML, plus the sitemap. Pure: strings in, strings out.
import type { PreviewGrid } from '../../src/community/share.ts';
import { SUPPORT_URL } from '../../src/support.ts';
import type { Page } from './pages.ts';

export const SITE = 'https://demo.xpo.dev/avi/vfx-tool/';
const REPO = 'https://github.com/Namigator/vfx-tool';
export type EffectCard = { id: string; label: string; description: string; picture: string; grid: PreviewGrid };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const pageUrl = (slug: string) => `${SITE}${slug}.html`;

const CSS = `*{box-sizing:border-box}body{margin:0;background:#0c0e12;color:#cfd6e4;font:17px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}
a{color:#7fb4ff}header,main,footer{max-width:1040px;margin:0 auto;padding:0 20px}header{display:flex;flex-wrap:wrap;gap:6px 18px;align-items:center;padding-top:16px;padding-bottom:16px}
header a{text-decoration:none;color:#cfd6e4;padding:6px 0}header a:hover,header a[aria-current]{color:#fff}header .home{font-weight:700;color:#fff;margin-right:auto}
h1{font-size:clamp(30px,5vw,46px);line-height:1.15;color:#fff;margin:36px 0 14px;text-wrap:balance}h2{color:#fff;font-size:24px;line-height:1.25;margin:48px 0 12px}
p,ul,ol{max-width:68ch}li{margin:6px 0}.intro{font-size:20px}.open{display:inline-block;margin:12px 0 4px;padding:13px 22px;border-radius:8px;background:#7fb4ff;color:#0b1020;font-weight:700;text-decoration:none}.open:hover{background:#a5caff}
.wide{display:block;width:100%;height:auto;border-radius:10px;margin:28px 0 0}pre{background:#151923;border:1px solid #2a3140;border-radius:8px;padding:14px 16px;overflow-x:auto;font-size:15px;max-width:760px}
.effects{list-style:none;padding:0;margin:20px 0;max-width:none;display:grid;grid-template-columns:repeat(auto-fill,minmax(min(210px,100%),1fr));gap:14px}
.effects li{margin:0;content-visibility:auto;contain-intrinsic-size:auto 260px}.effects a{display:block;height:100%;color:inherit;text-decoration:none;background:#12151d;border:1px solid #232a38;border-radius:10px;overflow:hidden}.effects a:hover,.effects a:focus-visible{border-color:#7fb4ff}
.effects strong{display:block;color:#fff;padding:10px 12px 0}.effects span{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;font-size:14px;line-height:1.45;margin:4px 12px 12px;color:#a4adbd}
.move{background-color:#0b0d12;background-repeat:no-repeat;animation-iteration-count:infinite}@keyframes x{from{background-position-x:0}to{background-position-x:100%}}@keyframes y{from{background-position-y:0}to{background-position-y:100%}}
@media(prefers-reduced-motion:reduce){.move{animation-play-state:paused}.effects a:hover .move{animation-play-state:running}}
.find{display:block;width:100%;max-width:420px;margin:24px 0 0;padding:12px 14px;font:inherit;color:#fff;background:#12151d;border:1px solid #3a4458;border-radius:8px}.find:focus{outline:2px solid #7fb4ff;outline-offset:1px}[hidden]{display:none!important}
.table{overflow-x:auto}table{border-collapse:collapse;width:100%;min-width:720px;font-size:16px;line-height:1.45}th,td{text-align:left;vertical-align:top;padding:12px 14px;border-bottom:1px solid #232a38}th{color:#fff}tbody th{white-space:nowrap}td:nth-child(2){background:#12151d;color:#fff}.note{font-size:14px;color:#a4adbd}
footer{border-top:1px solid #232a38;margin-top:64px;padding-top:20px;padding-bottom:40px;font-size:15px}`;

/** Library descriptions are written for the editor and AI agents: drops their node names and reference numbers. */
export function plainDescription(text: string): string {
  const plain = text.replace(/\s*\((?:\d\d-[A-Z]+|Attract|Vortex|HelixPath|ParticlePaths|EventDelay|matched against)[^)]*\)/g, '')
    .replace(/^No-sprite (?:showcase: )?/, '').replace(/Source→Target/g, 'from the start to the target')
    .replace(/\bSource\b/g, 'the start').replace(/\bTarget\b/g, 'the target');
  return plain.charAt(0).toUpperCase() + plain.slice(1);
}

/** A frame sheet played by CSS, like the editor's SheetPlayer. */
function moving(c: EffectCard): string {
  const g = c.grid, seconds = Math.max(0.4, g.durationTicks / 60);
  const style = `aspect-ratio:${g.frameWidth}/${g.frameHeight};background-image:url(${c.picture});background-size:${g.columns * 100}% ${g.rows * 100}%;animation-duration:${(seconds / g.rows).toFixed(3)}s,${seconds.toFixed(3)}s;`
    + `animation-name:${g.columns > 1 ? 'x' : 'none'},${g.rows > 1 ? 'y' : 'none'};animation-timing-function:steps(${Math.max(2, g.columns)},jump-none),steps(${Math.max(2, g.rows)},jump-none)`;
  return `<div class="move" style="${style}"></div>`;
}

const card = (c: EffectCard) => `<li><a href="index.html?preset=${c.id}">${moving(c)}<strong>${esc(c.label)}</strong><span>${esc(c.description)}</span></a></li>`;

function table(t: NonNullable<Page['table']>): string {
  const row = ([label, ...cells]: string[]) => `<tr><th scope="row">${esc(label)}</th>${cells.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`;
  return `<h2>${esc(t.heading)}</h2><div class="table" tabindex="0" role="region" aria-label="${esc(t.heading)}"><table><thead><tr>${t.columns.map(c => `<th scope="col">${esc(c)}</th>`).join('')}</tr></thead><tbody>${t.rows.map(row).join('')}</tbody></table></div><p class="note">${esc(t.note)}</p>`;
}

/** Every word typed has to be in the effect's name or description. */
const SEARCH = `<input class="find" type="search" placeholder="Search: fire, ice, beam, smoke..." aria-label="Search effects"><p class="none" hidden>No effect matches that. Try a shorter word, like fire or water.</p>
<script>addEventListener('DOMContentLoaded',()=>{const box=document.querySelector('.find'),none=document.querySelector('.none'),cards=[...document.querySelectorAll('.effects li')].map(li=>[li,li.textContent.toLowerCase()]);
const find=()=>{const words=box.value.toLowerCase().split(/\\s+/).filter(Boolean);let shown=0;for(const [li,text] of cards){li.hidden=!words.every(w=>text.includes(w));if(!li.hidden)shown++}none.hidden=shown>0};box.addEventListener('input',find);find()})</script>`;

export function renderPage(page: Page, all: readonly Page[], effects: readonly EffectCard[]): string {
  const url = pageUrl(page.slug), list = (items: string[], tag: 'ul' | 'ol') => `<${tag}>${items.map(i => `<li>${esc(i)}</li>`).join('')}</${tag}>`;
  const structured = {
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'WebPage', url, name: page.heading, description: page.description, isPartOf: { '@type': 'WebSite', name: 'VFX Oven', url: SITE } },
      { '@type': 'FAQPage', mainEntity: page.questions.map(({ q, a }) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
    ],
  };
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#0c0e12">
<title>${esc(page.title)}</title><meta name="description" content="${esc(page.description)}"><link rel="canonical" href="${url}">
<link rel="icon" type="image/svg+xml" href="logo.svg"><link rel="apple-touch-icon" href="apple-touch-icon.png">
<meta property="og:type" content="website"><meta property="og:site_name" content="VFX Oven"><meta property="og:title" content="${esc(page.heading)}"><meta property="og:description" content="${esc(page.description)}"><meta property="og:url" content="${url}"><meta property="og:image" content="${SITE}og-image.png?v=3"><meta name="twitter:card" content="summary_large_image">
<script type="application/ld+json">${JSON.stringify(structured).replace(/</g, '\\u003c')}</script>
<style>${CSS}</style></head><body>
<header><a class="home" href="index.html">VFX Oven</a>${all.map(p => `<a href="${p.slug}.html"${p === page ? ' aria-current="page"' : ''}>${esc(p.link)}</a>`).join('')}</header>
<main><h1>${esc(page.heading)}</h1><p class="intro">${esc(page.intro)}</p><a class="open" href="index.html">Open the editor</a>
${page.picture ? `<img class="wide" src="pictures/${page.picture.file}" width="${page.picture.width}" height="${page.picture.height}" alt="${esc(page.picture.alt)}">` : ''}
${page.steps ? `<h2>${esc(page.steps.heading)}</h2>${list(page.steps.items, 'ol')}` : ''}
${page.code ? `<h2>${esc(page.code.heading)}</h2><pre><code>${esc(page.code.text)}</code></pre>` : ''}
${page.table ? table(page.table) : ''}
${page.effects === 'all' ? SEARCH : '<h2>Start from one of these</h2>'}<ul class="effects">${effects.map(card).join('')}</ul>${page.effects === 'all' ? '' : '<p><a href="effects.html">See all effects</a></p>'}
${page.sections.map(s => `<h2>${esc(s.heading)}</h2>${(s.paragraphs ?? []).map(p => `<p>${esc(p)}</p>`).join('')}${s.items ? list(s.items, 'ul') : ''}`).join('\n')}
<h2>Questions</h2>${page.questions.map(({ q, a }) => `<h3>${esc(q)}</h3><p>${esc(a)}</p>`).join('')}
<a class="open" href="index.html">Open the editor</a></main>
<footer><p>VFX Oven is free. If it saved you time, you can <a href="${SUPPORT_URL}">support it on Ko-fi</a>.</p><a href="${REPO}">GitHub</a> · <a href="${REPO}/blob/main/docs/ai-guide/export.md">Export guide</a> · <a href="${REPO}/blob/main/PRIVACY.md">Privacy</a></footer>
</body></html>
`;
}

export const renderSitemap = (pages: readonly Page[], date: string): string => `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[SITE, ...pages.map(p => pageUrl(p.slug))].map(u => `  <url><loc>${u}</loc><lastmod>${date}</lastmod></url>`).join('\n')}
</urlset>
`;
