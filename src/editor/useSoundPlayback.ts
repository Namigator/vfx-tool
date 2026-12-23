// Playing an effect's compiled sound mix in the editor: device context, transport, status line and WAV download.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { AudioTransport, type AudioBufferLike, type AudioContextLike, type BufferSourceLike, type PlayResult } from '../audio/transport.ts';
import type { MixResult } from '../audio/mix.ts';
import { encodeWavPcm16Stereo } from '../audio/wav.ts';
import { downloadFile } from './download.ts';

/** The validated canonical mix of one audio compile; the revision changes on every compile. */
type HeldAudio = { revision: string; mix: MixResult };

const PLAY_FAILURES: Record<Extract<PlayResult, { ok: false }>['reason'], string> = {
  'no-buffer': 'no mix is loaded.',
  'suspended': 'the browser kept audio suspended. Click Play sound again.',
  'resume-rejected': 'the browser refused to start audio.',
  'stale': 'the request was superseded.',
  'disposed': 'audio was shut down.',
  'offset-out-of-range': 'the start position is outside the mix.',
};

/**
 * Adapts a native AudioContext to the transport's minimal interface without casts. Buffer sources are
 * wrapped because the native onended handler takes an Event and a `this`; buffers and connect targets are
 * checked at runtime to be native Web Audio objects.
 */
function browserAudioContext(ctx: AudioContext): AudioContextLike {
  const wrapSource = (node: AudioBufferSourceNode): BufferSourceLike => {
    let ended: (() => void) | null = null;
    node.onended = () => { ended?.(); };
    return {
      get buffer(): AudioBufferLike | null { return node.buffer; },
      set buffer(b: AudioBufferLike | null) {
        if (b !== null && !(b instanceof AudioBuffer)) throw new TypeError('buffer must be a native AudioBuffer');
        node.buffer = b;
      },
      get onended(): (() => void) | null { return ended; },
      set onended(f: (() => void) | null) { ended = f; },
      start: (when: number, offset: number) => node.start(when, offset),
      stop: () => node.stop(),
      connect: (destination: unknown) => {
        if (!(destination instanceof AudioNode)) throw new TypeError('destination must be a native AudioNode');
        return node.connect(destination);
      },
      disconnect: () => node.disconnect(),
    };
  };
  return {
    get currentTime() { return ctx.currentTime; },
    get state() { return ctx.state; },
    get destination() { return ctx.destination; },
    resume: () => ctx.resume(),
    createGain: () => ctx.createGain(),
    createBufferSource: () => wrapSource(ctx.createBufferSource()),
    createBuffer: (channels: number, length: number, sampleRate: number) => ctx.createBuffer(channels, length, sampleRate),
    getOutputTimestamp: () => ctx.getOutputTimestamp(),
  };
}

export type SoundPlayback = {
  /** The mix of the current document (null = no sound); `heldRef` is the same for callbacks. */
  audio: HeldAudio | null;
  heldRef: RefObject<HeldAudio | null>;
  status: string;
  /** Replaces the mix; whatever still plays stops. */
  hold: (mix: MixResult | null) => void;
  play: (fromTick?: number) => Promise<void>;
  stop: (status: string) => void;
  downloadWav: (name: string) => void;
};

export function useSoundPlayback(): SoundPlayback {
  // Audio audition: the canonical mix of the current compile (null when absent/invalid), plus the lazily
  // created device context and transport. The token invalidates pending plays and end-of-sound timers.
  const [audio, setAudio] = useState<HeldAudio | null>(null);
  const [soundStatus, setSoundStatus] = useState('');
  const audioRef = useRef<HeldAudio | null>(null);
  const audioRevisionRef = useRef(0);
  const audioContextRef = useRef<AudioContext | null>(null);
  const transportRef = useRef<AudioTransport | null>(null);
  const soundTokenRef = useRef(0);
  const soundTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Stops any audition sound and invalidates in-flight Play clicks. */
  const stopSound = useCallback((status: string) => {
    soundTokenRef.current++;
    if (soundTimerRef.current !== null) { clearTimeout(soundTimerRef.current); soundTimerRef.current = null; }
    transportRef.current?.stop();
    setSoundStatus(status);
  }, []);

  const hold = useCallback((mix: MixResult | null) => {
    if (transportRef.current?.status === 'playing') stopSound('Sound stopped: the document changed.');
    else stopSound('');
    audioRef.current = mix ? { revision: `audio-${++audioRevisionRef.current}`, mix } : null;
    setAudio(audioRef.current);
  }, [stopSound]);

  /** User gesture only: lazily creates the AudioContext, loads the current mix and plays it from the start. */
  /** Plays the held mix from `fromTick` (800 samples per tick); the visual transport calls this to stay in sync. */
  const playSound = useCallback(async (fromTick = 0) => {
    const held = audioRef.current;
    if (!held) return;
    const token = ++soundTokenRef.current;
    if (soundTimerRef.current !== null) { clearTimeout(soundTimerRef.current); soundTimerRef.current = null; }
    let transport = transportRef.current;
    if (!transport) {
      if (typeof AudioContext !== 'function') { setSoundStatus('Sound unavailable: this browser has no Web Audio AudioContext.'); return; }
      try {
        const ctx = new AudioContext();
        audioContextRef.current = ctx;
        transport = new AudioTransport(browserAudioContext(ctx));
        transportRef.current = transport;
      } catch (e) {
        setSoundStatus(`Sound unavailable: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
    }
    try {
      if (transport.currentRevision !== held.revision) transport.setMix(held.revision, held.mix);
    } catch (e) {
      setSoundStatus(`Sound rejected: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    setSoundStatus('Starting sound…');
    const offset = Math.max(0, Math.round(fromTick * 800));
    if (offset >= held.mix.left.length) { setSoundStatus('Sound already finished at this tick.'); return; }
    const r = await transport.play(offset);
    if (token !== soundTokenRef.current) return; // Stopped, replaced or unmounted meanwhile.
    if (audioRef.current !== held) { transport.stop(); return; }
    if (!r.ok) { setSoundStatus(`Sound not played: ${PLAY_FAILURES[r.reason]}`); return; }
    setSoundStatus(offset === 0 ? 'Playing sound from the start.' : `Playing sound from tick ${fromTick}.`);
    const ms = ((held.mix.left.length - offset) / held.mix.sampleRate) * 1000 + 250;
    soundTimerRef.current = setTimeout(() => {
      soundTimerRef.current = null;
      if (token === soundTokenRef.current) setSoundStatus('Sound finished.');
    }, ms);
  }, []);

  /** Downloads the exact mix held for the current audio revision; never re-renders. */
  const downloadWav = useCallback((name: string) => {
    const held = audioRef.current;
    if (!held) return;
    let bytes: Uint8Array;
    try {
      bytes = encodeWavPcm16Stereo(held.mix.left, held.mix.right, held.mix.sampleRate);
    } catch (e) {
      setSoundStatus(`WAV export failed: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    downloadFile(bytes, `${(name || 'effect').replace(/[^\w.-]+/g, '_')}.wav`, 'audio/wav');
  }, []);

  // Audio device lifetime: nothing is created until Play sound; unmount releases the transport and context.
  useEffect(() => () => {
    soundTokenRef.current++;
    if (soundTimerRef.current !== null) { clearTimeout(soundTimerRef.current); soundTimerRef.current = null; }
    transportRef.current?.dispose();
    transportRef.current = null;
    const ctx = audioContextRef.current;
    audioContextRef.current = null;
    ctx?.close().catch(() => { /* already closed */ });
  }, []);

  return { audio, heldRef: audioRef, status: soundStatus, hold, play: playSound, stop: stopSound, downloadWav };
}
