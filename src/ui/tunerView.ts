import type { AudioInputEngine } from '../audio/audioInputEngine';
import { GuitarSynth } from '../audio/guitarSynth';
import {
  freqToNoteInfo,
  midiToFreq,
  midiToNoteName,
  STRING_COLORS,
  TUNING_PRESETS,
} from '../core/musicTheory';
import type { AudioFrame } from '../core/types';

export interface TunerViewDeps {
  audioInput: AudioInputEngine;
  onToggleMic: () => Promise<void>;
  isMicLive: () => boolean;
}

export class TunerView {
  private root: HTMLElement;
  private deps: TunerViewDeps;
  private selectedTuningId = TUNING_PRESETS[0].id;
  private smoothedCents = 0;
  private currentFreq: number | null = null;
  private currentNoteName = '--';
  private currentMidi: number | null = null;
  private lastSignalMs = 0;
  private tunedHoldMap = new Map<number, number>(); // stringIdx -> ms acumulados afinado
  private tunedStrings = new Set<number>();

  private rafId: number | null = null;
  private unsubAudio: (() => void) | null = null;
  private synth: GuitarSynth | null = null;

  constructor(container: HTMLElement, deps: TunerViewDeps) {
    this.root = container;
    this.deps = deps;
    this.renderDom();

    this.unsubAudio = this.deps.audioInput.subscribe((frame) => {
      this.handleFrame(frame);
    });
    this.startLoop();
  }

  private renderDom(): void {
    const preset = TUNING_PRESETS.find((p) => p.id === this.selectedTuningId) ?? TUNING_PRESETS[0];

    this.root.innerHTML = `
      <div class="view-scroll">
        <div class="tuner-layout">
          <div class="panel">
            <div class="panel-header">
              <div>
                <h2 class="panel-title">Afinador Cromático de Alta Precisão</h2>
                <div class="muted">Algoritmo YIN sub-Hz • Clique em uma corda abaixo para ouvir o tom guia</div>
              </div>
              <div class="deck-group">
                <select id="tuner-tuning-select" class="select">
                  ${TUNING_PRESETS.map((p) => `<option value="${p.id}" ${p.id === this.selectedTuningId ? 'selected' : ''}>${p.name}</option>`).join('')}
                </select>
                <button id="btn-tuner-mic" class="btn ${this.deps.isMicLive() ? 'btn-success' : 'btn-primary'}" type="button">
                  ${this.deps.isMicLive() ? 'Microfone Ativo' : 'Ligar Microfone'}
                </button>
              </div>
            </div>

            <div class="tuner-stage">
              <canvas id="tuner-canvas" class="tuner-canvas"></canvas>
              <div class="tuner-readout">
                <div id="tuner-note" class="tuner-note">--</div>
                <div id="tuner-meta" class="tuner-meta">Toque uma corda na sua guitarra</div>
              </div>

              <div id="tuner-strings-grid" class="tuner-strings-grid">
                ${preset.tuning
                  .slice()
                  .reverse()
                  .map((midi, revIdx) => {
                    const stringNum = 6 - revIdx;
                    const color = STRING_COLORS[stringNum - 1];
                    const name = midiToNoteName(midi, true);
                    const freq = midiToFreq(midi).toFixed(1);
                    const isTuned = this.tunedStrings.has(stringNum);
                    return `
                      <button type="button" class="tuner-string-card ${isTuned ? 'is-tuned' : ''}" data-tuner-string="${stringNum}" data-midi="${midi}">
                        <span class="tag" style="border-color:${color};color:${color}">Corda ${stringNum}</span>
                        <strong style="font-size:20px;font-family:var(--font-display)">${name}</strong>
                        <span class="mono muted" style="font-size:11px">${freq} Hz</span>
                      </button>
                    `;
                  })
                  .join('')}
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    this.bindEvents();
  }

  private bindEvents(): void {
    const select = this.root.querySelector('#tuner-tuning-select') as HTMLSelectElement;
    select.addEventListener('change', () => {
      this.selectedTuningId = select.value;
      this.tunedStrings.clear();
      this.tunedHoldMap.clear();
      this.renderDom();
    });

    this.root.querySelector('#btn-tuner-mic')?.addEventListener('click', () => {
      void this.deps.onToggleMic().then(() => {
        const btn = this.root.querySelector('#btn-tuner-mic');
        if (btn) {
          const live = this.deps.isMicLive();
          btn.textContent = live ? 'Microfone Ativo' : 'Ligar Microfone';
          btn.classList.toggle('btn-success', live);
          btn.classList.toggle('btn-primary', !live);
        }
      });
    });

    this.root.querySelectorAll('.tuner-string-card').forEach((card) => {
      card.addEventListener('click', () => {
        const midi = Number((card as HTMLElement).dataset.midi);
        void this.playReferenceTone(midi);
      });
    });
  }

  private async playReferenceTone(midi: number): Promise<void> {
    const ctx = await this.deps.audioInput.ensureResumed();
    if (!this.synth) {
      this.synth = new GuitarSynth(ctx);
    }
    this.synth.playNote(midi, 1.5, ctx.currentTime + 0.02, 0.45);
  }

  private handleFrame(frame: AudioFrame): void {
    if (!frame.gateOpen || !frame.freq || frame.clarity < 0.72) return;
    const info = freqToNoteInfo(frame.freq);
    this.currentFreq = frame.freq;
    this.currentMidi = info.midi;
    this.currentNoteName = info.fullName;
    this.smoothedCents += (info.cents - this.smoothedCents) * 0.35;
    this.lastSignalMs = performance.now();

    const preset = TUNING_PRESETS.find((p) => p.id === this.selectedTuningId) ?? TUNING_PRESETS[0];
    preset.tuning.forEach((targetMidi, idx) => {
      const stringNum = idx + 1;
      if (targetMidi === info.midi && Math.abs(info.cents) <= 6) {
        const acc = (this.tunedHoldMap.get(stringNum) ?? 0) + 18;
        this.tunedHoldMap.set(stringNum, acc);
        if (acc >= 350 && !this.tunedStrings.has(stringNum)) {
          this.tunedStrings.add(stringNum);
          this.root
            .querySelector(`.tuner-string-card[data-tuner-string="${stringNum}"]`)
            ?.classList.add('is-tuned');
        }
      }
    });
  }

  private startLoop(): void {
    let lastDraw = performance.now();
    const draw = (now: number) => {
      const dt = now - lastDraw;
      lastDraw = now;
      if (now - this.lastSignalMs > 600) {
        this.currentFreq = null;
        this.currentMidi = null;
        this.currentNoteName = '--';
        this.smoothedCents *= Math.max(0, 1 - dt * 0.004);
      }
      this.drawGauge();
      this.updateReadout();
      this.rafId = window.requestAnimationFrame(draw);
    };
    this.rafId = window.requestAnimationFrame(draw);
  }

  private updateReadout(): void {
    const noteEl = this.root.querySelector('#tuner-note');
    const metaEl = this.root.querySelector('#tuner-meta');
    if (!noteEl || !metaEl) return;

    const inTune = this.currentFreq !== null && Math.abs(this.smoothedCents) <= 5;
    noteEl.textContent = this.currentNoteName;
    noteEl.classList.toggle('is-in-tune', inTune);

    if (this.currentFreq !== null) {
      const sign = this.smoothedCents >= 0 ? '+' : '';
      const dir =
        Math.abs(this.smoothedCents) <= 5
          ? 'Afinada!'
          : this.smoothedCents < 0
            ? 'Aperte a tarraxa (grave)'
            : 'Afrouxe a tarraxa (aguda)';
      metaEl.textContent = `${this.currentFreq.toFixed(1)} Hz • ${sign}${this.smoothedCents.toFixed(0)} cents • ${dir}`;
    } else {
      metaEl.textContent = this.deps.isMicLive()
        ? 'Toque uma corda da guitarra por vez'
        : 'Ligue o microfone para afinar sua guitarra';
    }

    const preset = TUNING_PRESETS.find((p) => p.id === this.selectedTuningId) ?? TUNING_PRESETS[0];
    this.root.querySelectorAll('.tuner-string-card').forEach((card) => {
      const sNum = Number((card as HTMLElement).dataset.tunerString);
      const targetMidi = preset.tuning[sNum - 1];
      card.classList.toggle('is-active', this.currentMidi === targetMidi);
    });
  }

  private drawGauge(): void {
    const canvas = this.root.querySelector('#tuner-canvas') as HTMLCanvasElement | null;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(260, Math.floor(rect.width));
    const h = Math.max(140, Math.floor(rect.height));
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const cx = w / 2;
    const cy = h - 18;
    const radius = Math.min(w * 0.42, h - 32);

    // Arco de fundo (-50 a +50 cents -> -65deg a +65deg do topo)
    const startAng = -Math.PI / 2 - (65 * Math.PI) / 180;
    const endAng = -Math.PI / 2 + (65 * Math.PI) / 180;

    ctx.beginPath();
    ctx.arc(cx, cy, radius, startAng, endAng);
    ctx.strokeStyle = '#262F3D';
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.stroke();

    // Zona verde (±5 cents)
    const greenSpan = (6.5 * Math.PI) / 180;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, -Math.PI / 2 - greenSpan, -Math.PI / 2 + greenSpan);
    ctx.strokeStyle = '#22C55E';
    ctx.lineWidth = 10;
    ctx.stroke();

    // Marcações de escala
    for (let c = -50; c <= 50; c += 10) {
      const ang = -Math.PI / 2 + ((c / 50) * 65 * Math.PI) / 180;
      const rIn = radius - 14;
      const rOut = radius + 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * rIn, cy + Math.sin(ang) * rIn);
      ctx.lineTo(cx + Math.cos(ang) * rOut, cy + Math.sin(ang) * rOut);
      ctx.strokeStyle = c === 0 ? '#22C55E' : '#64748B';
      ctx.lineWidth = c === 0 ? 2.5 : 1.5;
      ctx.stroke();
    }

    // Agulha
    const clampedCents = Math.max(-50, Math.min(50, this.smoothedCents));
    const needleAng = -Math.PI / 2 + ((clampedCents / 50) * 65 * Math.PI) / 180;
    const inTune = this.currentFreq !== null && Math.abs(clampedCents) <= 5;
    const activeColor =
      this.currentFreq === null ? '#64748B' : inTune ? '#22C55E' : '#F59E0B';

    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(
      cx + Math.cos(needleAng) * (radius - 6),
      cy + Math.sin(needleAng) * (radius - 6)
    );
    ctx.strokeStyle = activeColor;
    ctx.lineWidth = 3.5;
    ctx.lineCap = 'round';
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, 7, 0, Math.PI * 2);
    ctx.fillStyle = activeColor;
    ctx.fill();
  }

  destroy(): void {
    if (this.rafId !== null) window.cancelAnimationFrame(this.rafId);
    this.unsubAudio?.();
  }
}
