import { midiToFreq } from '../core/musicTheory';
import type { AudioFrame, ChartEvent } from '../core/types';

export type VirtualFrameCallback = (frame: AudioFrame) => void;

/**
 * Simulador de guitarra via teclado para testar pista 3D, afinador e Wait Mode sem microfone.
 */
export class VirtualGuitarInput {
  private enabled = false;
  private listener: VirtualFrameCallback | null = null;
  private tuningProvider: () => number[] = () => [64, 59, 55, 50, 45, 40];
  private targetEventProvider: () => ChartEvent | null = () => null;
  private audioTrigger: ((midis: number[]) => void) | null = null;

  private boundKeyDown = (e: KeyboardEvent) => this.handleKeyDown(e);

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (enabled) {
      window.addEventListener('keydown', this.boundKeyDown);
    } else {
      window.removeEventListener('keydown', this.boundKeyDown);
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  onFrame(cb: VirtualFrameCallback): void {
    this.listener = cb;
  }

  setProviders(opts: {
    getTuning: () => number[];
    getTargetEvent: () => ChartEvent | null;
    playSyntheticTone?: (midis: number[]) => void;
  }): void {
    this.tuningProvider = opts.getTuning;
    this.targetEventProvider = opts.getTargetEvent;
    this.audioTrigger = opts.playSyntheticTone ?? null;
  }

  triggerTargetEvent(): void {
    if (!this.enabled || !this.listener) return;
    const target = this.targetEventProvider();
    if (!target) return;

    const validMidis = target.notes.filter((n) => n.fret >= 0).map((n) => n.midi);
    const primaryMidi = validMidis[0] ?? 40;
    this.emitMidis(validMidis.length > 0 ? validMidis : [primaryMidi]);
  }

  triggerOpenString(stringNum: number): void {
    if (!this.enabled || !this.listener) return;
    const tuning = this.tuningProvider();
    const idx = Math.max(0, Math.min(tuning.length - 1, stringNum - 1));
    this.emitMidis([tuning[idx]]);
  }

  emitMidis(midis: number[]): void {
    if (!this.listener || midis.length === 0) return;
    const primary = midis[0];
    this.audioTrigger?.(midis);
    this.listener({
      timestamp: performance.now(),
      rms: 0.25,
      gateOpen: true,
      freq: midiToFreq(primary),
      midi: primary,
      cents: 0,
      clarity: 0.99,
      isOnset: true,
      source: 'virtual',
      virtualMidis: midis,
    });
  }

  private handleKeyDown(e: KeyboardEvent): void {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.code === 'Space' || e.code === 'KeyJ') {
      e.preventDefault();
      this.triggerTargetEvent();
      return;
    }

    const stringKeyMap: Record<string, number> = {
      Digit1: 1,
      Digit2: 2,
      Digit3: 3,
      Digit4: 4,
      Digit5: 5,
      Digit6: 6,
    };
    const str = stringKeyMap[e.code];
    if (str) {
      e.preventDefault();
      this.triggerOpenString(str);
    }
  }

  destroy(): void {
    this.setEnabled(false);
    this.listener = null;
  }
}
