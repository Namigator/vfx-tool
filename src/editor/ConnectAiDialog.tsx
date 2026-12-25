// "Connect AI": how to let your own AI app (Claude, Cursor, ...) build in this editor tab, and the state of that link.
import { useState } from 'react';
import type { AgentLink } from '../agent/useAgentLink.ts';
import { installWays } from '../agent/install.ts';

const EXAMPLE = 'Make a blue fireball in VFX Studio';

export function ConnectAiDialog({ link, onClose }: { link: AgentLink; onClose: () => void }) {
  const [ways] = useState(installWays);
  const [pick, setPick] = useState(ways[0].id);
  const [copied, setCopied] = useState('');
  const way = ways.find(w => w.id === pick)!;
  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => setCopied(text), () => setCopied('failed'));
  const copyButton = (text: string) => <button type="button" className="pv2-primary" onClick={() => copy(text)}>{copied === text ? 'Copied' : 'Copy'}</button>;
  return (
    <div className="pv2-banner pv2-connect" role="dialog" aria-label="Connect your AI">
      <strong>Connect your AI</strong>
      <span className="pv2-note">Your AI app builds the effect here while you watch, and you can change anything it made. No account or key.</span>
      {link.state === 'connected' && <span className="pv2-connect-on" role="status">Connected to {link.app}. Ask it for an effect.</span>}
      <ol>
        <li>
          On your computer, add VFX Studio to your AI app, once:
          <div className="pv2-segmented pv2-connect-apps" role="group" aria-label="Your AI app">
            {ways.map(w => <button key={w.id} type="button" aria-pressed={w.id === pick} onClick={() => setPick(w.id)}>{w.app}</button>)}
          </div>
          <div className="pv2-connect-way">
            <span>{way.how}</span>
            {way.copy && <><code>{way.copy}</code>{copyButton(way.copy)}</>}
            {way.link && <a className="pv2-connect-link" href={way.link.href} {...(way.link.download ? { download: '' } : {})}>{way.link.label}</a>}
            {pick !== 'claude-desktop' && <span className="pv2-note">Needs <a className="pv2-link" href="https://nodejs.org" target="_blank" rel="noopener noreferrer">Node.js</a> on this computer.</span>}
          </div>
        </li>
        <li>
          Ask it for an effect:
          <div className="pv2-connect-way"><code>{EXAMPLE}</code>{copyButton(EXAMPLE)}</div>
          <span className="pv2-note">VFX Studio opens by itself. If the browser asks to reach apps on this computer, press Allow. Works in Chrome, Edge and Firefox, not in Safari.</span>
        </li>
      </ol>
      {copied === 'failed' && <span className="pv2-warn" role="alert">The browser did not allow copying. Select the text and copy it.</span>}
      <div><button type="button" onClick={onClose}>Close</button></div>
    </div>
  );
}

/** Shown while the page opened by an AI app is not connected (yet). */
export function AgentNotice({ link }: { link: AgentLink }) {
  if (link.state === 'connecting') return <span className="pv2-note" role="status">Connecting to {link.app || 'your AI app'}… If the browser asks to reach apps on this computer, press Allow.</span>;
  if (link.state === 'unreachable') return (
    <span className="pv2-stale" role="alert">
      Could not reach your AI app. Allow this site to reach apps on this computer (the icon left of the address), then try again.
      <button type="button" onClick={link.retry}>Try again</button>
      <button type="button" onClick={link.dismiss}>Dismiss</button>
    </span>
  );
  if (link.state === 'ended') return <span className="pv2-note" role="status">{link.app} disconnected. Your effect is safe here; ask your AI again to reconnect.</span>;
  if (link.state === 'replaced') return <span className="pv2-note" role="status">{link.app} is now working in another VFX Studio tab.</span>;
  return null;
}
