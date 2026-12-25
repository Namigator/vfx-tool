// Tells Bing and the other IndexNow search engines (ChatGPT's search uses Bing) that the site's pages are new or changed.
// Run it after a deploy is live. Without --send it only lists what it would announce.
// Usage: npm run announce [-- --send]
import { PAGES } from './pages.ts';
import { pageUrl, SITE } from './render.ts';

// Public on purpose: the same text is served at SITE/<key>.txt, which proves the pages are ours.
const KEY = 'e97c231523a5ab3d4c8f587a16b06f4f';
const body = { host: new URL(SITE).host, key: KEY, keyLocation: `${SITE}${KEY}.txt`, urlList: [SITE, ...PAGES.map(p => pageUrl(p.slug))] };

console.log(body.urlList.join('\n'));
if (process.argv.includes('--send')) {
  for (const url of [body.keyLocation, ...body.urlList]) {
    const status = (await fetch(url)).status;
    if (status !== 200) throw new Error(`${url} answers ${status}; deploy the site first.`);
  }
  const answer = await fetch('https://api.indexnow.org/indexnow', { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(body) });
  console.log(`IndexNow answered ${answer.status} ${await answer.text()}`);
  if (!answer.ok) process.exitCode = 1;
}
