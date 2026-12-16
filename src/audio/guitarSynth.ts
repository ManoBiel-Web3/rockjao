import { midiToFreq } from '../core/musicTheory';
import type { NoteTechnique, TabNote } from '../core/types';

/**
 * Sintetizador leve de guitarra usando síntese Karplus-Strong (corda dedilhada)
 * mais metrônomo de estúdio, sem dependência de SoundFonts externos.
 */
export class GuitarSynth {
  private ctx: AudioContext;
  private masterGain: GainNode;
  private bufferCache = new Map<string, AudioBuffer>();

  constructor(ctx: AudioContext) {
    this.ctx = ctx;
    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = 0.7;
    this.masterGain.connect(ctx.destination);
  }

  private getPluckBuffer(midi: number, durationSec: number, palmMute: boolean): AudioBuffer {
    const durBucket = Math.max(0.25, Math.min(2.6, Math.round(durationSec * 4) / 4));
    const key = `${midi}:${durBucket}:${palmMute ? 1 : 0}`;
    const cached = this.bufferCache.get(key);
    if (cached) return cached;

    const sr = this.ctx.sampleRate;
    const totalSamples = Math.max(256, Math.floor(sr * durBucket));
    const buffer = this.ctx.createBuffer(1, totalSamples, sr);
    const out = buffer.getChannelData(0);

    const freq = midiToFreq(midi);
    const delayLen = Math.max(2, Math.round(sr / freq));
    const delayLine = new Float32Array(delayLen);

    // Excitação inicial com ruído suavizado (ataque de palheta)
    let lp = 0;
    for (let i = 0; i < delayLen; i++) {
      const white = Math.random() * 2 - 1;
      lp = lp * 0.45 + white * 0.55;
      delayLine[i] = lp;
    }

    const damping = palmMute ? 0.965 : 0.996;
    const blend = palmMute ? 0.35 : 0.5;
    let ptr = 0;

    for (let i = 0; i < totalSamples; i++) {
      const curr = delayLine[ptr];
      const nextPtr = (ptr + 1) % delayLen;
      const next = delayLine[nextPtr];
      out[i] = curr * 0.7;

      const filtered = (curr * blend + next * (1 - blend)) * damping;
      delayLine[ptr] = filtered;
      ptr = nextPtr;
    }

    // Fade-out suave nos últimos 20ms
    const fadeSamples = Math.min(totalSamples, Math.floor(sr * 0.02));
    for (let i = 0; i < fadeSamples; i++) {
      out[totalSamples - 1 - i] *= i / fadeSamples;
    }

    if (this.bufferCache.size > 240) {
      this.bufferCache.clear();
    }
    this.bufferCache.set(key, buffer);
    return buffer;
  }

  playNote(
    midi: number,
    durationSec = 0.8,
    whenSec = this.ctx.currentTime,
    volume = 0.35,
    technique: NoteTechnique = 'normal'
  ): void {
    if (volume <= 0.001) return;

    if (technique === 'dead') {
      this.playDeadNote(whenSec, volume);
      return;
    }

    const palmMute = technique === 'palmMute';
    const dur = palmMute ? Math.min(0.28, durationSec) : Math.max(0.25, durationSec);
    const buf = this.getPluckBuffer(midi, dur, palmMute);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;

    const gain = this.ctx.createGain();
    const startGain = technique === 'hammer' || technique === 'pull' ? volume * 0.72 : volume;
    gain.gain.setValueAtTime(startGain, whenSec);

    src.connect(gain);
    gain.connect(this.masterGain);
    src.start(Math.max(this.ctx.currentTime, whenSec));
  }

  playChord(notes: TabNote[], whenSec = this.ctx.currentTime, volume = 0.35): void {
    if (volume <= 0.001 || notes.length === 0) return;
    // Ordena da corda mais grave (6) para a mais aguda (1) simulando palhetada descendente
    const ordered = [...notes].sort((a, b) => b.string - a.string);
    const perNoteVol = volume / Math.sqrt(ordered.length);
    ordered.forEach((n, idx) => {
      const strumOffset = idx * 0.011;
      this.playNote(n.midi, n.durationSec, whenSec + strumOffset, perNoteVol, n.technique);
    });
  }

  private playDeadNote(whenSec: number, volume: number): void {
    const sr = this.ctx.sampleRate;
    const len = Math.floor(sr * 0.045);
    const buf = this.ctx.createBuffer(1, len, sr);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.25));
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 950;
    bp.Q.value = 1.4;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(volume * 0.55, whenSec);

    src.connect(bp);
    bp.connect(gain);
    gain.connect(this.masterGain);
    src.start(Math.max(this.ctx.currentTime, whenSec));
  }

  playMetronomeClick(isAccent: boolean, whenSec = this.ctx.currentTime, volume = 0.35): void {
    if (volume <= 0.001) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(isAccent ? 1320 : 880, whenSec);
    gain.gain.setValueAtTime(volume * (isAccent ? 0.5 : 0.32), whenSec);
    gain.gain.exponentialRampToValueAtTime(0.001, whenSec + 0.045);

    osc.connect(gain);
    gain.connect(this.masterGain);
    const t = Math.max(this.ctx.currentTime, whenSec);
    osc.start(t);
    osc.stop(t + 0.05);
  }
}
