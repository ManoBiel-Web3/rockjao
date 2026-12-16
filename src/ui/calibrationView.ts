import type { AudioDeviceInfo, AudioInputEngine } from '../audio/audioInputEngine';
import { GuitarSynth } from '../audio/guitarSynth';
import type { AudioCalibration, AudioProfile } from '../core/types';

export interface CalibrationViewDeps {
  audioInput: AudioInputEngine;
  onCalibrationChanged: (cal: AudioCalibration) => void;
  onToggleMic: () => Promise<void>;
  isMicLive: () => boolean;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

const PROFILES: { id: AudioProfile; title: string; desc: string }[] = [
  {
    id: 'mic-clean',
    title: 'Microfone (Limpo / Acústico)',
    desc: 'Violão ou guitarra no amp limpo captados pelo mic do PC.',
  },
  {
    id: 'mic-distorted',
    title: 'Microfone (Com Distorção)',
    desc: 'Amp com overdrive/distorção; ajusta tolerância de harmônicos.',
  },
  {
    id: 'interface-direct',
    title: 'Interface / Cabo P10 Direto',
    desc: 'Sinal limpo direto via interface USB sem ruído de sala.',
  },
];

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export class CalibrationView {
  private root: HTMLElement;
  private deps: CalibrationViewDeps;
  private devices: AudioDeviceInfo[] = [];

  private rafId: number | null = null;
  private waveBuf = new Float32Array(1024);
  private specBuf = new Float32Array(4096);

  // Calibrador interativo de latência por batida
  private tapTimerId: number | null = null;
  private tapNextBeatMs = 0;
  private tapDeltas: number[] = [];
  private tapRunning = false;
  private synth: GuitarSynth | null = null;

  constructor(container: HTMLElement, deps: CalibrationViewDeps) {
    this.root = container;
    this.deps = deps;
    this.renderDom();
    void this.refreshDevices();
    this.startVisualizer();
  }

  private async refreshDevices(): Promise<void> {
    this.devices = await this.deps.audioInput.listAudioInputs();
    const sel = this.root.querySelector('#cal-device-select') as HTMLSelectElement | null;
    if (!sel) return;
    const currentId = this.deps.audioInput.getCalibration().deviceId;
    sel.innerHTML = `<option value="">Microfone Padrão do Sistema</option>` +
      this.devices
        .map(
          (d) =>
            `<option value="${escapeHtml(d.deviceId)}" ${d.deviceId === currentId ? 'selected' : ''}>${escapeHtml(d.label)}</option>`
        )
        .join('');
  }

  private renderDom(): void {
    const cal = this.deps.audioInput.getCalibration();
    const live = this.deps.isMicLive();

    this.root.innerHTML = `
      <div class="view-scroll">
        <div class="stack-v">
          <div class="alert-banner">
            <strong>Dica de Ouro para Microfone:</strong> Use <strong>fones de ouvido</strong> caso ative o Áudio Guia ou Backing Track — assim o microfone ouve apenas sua guitarra e evita pontuação fantasma.
          </div>

          <div class="cal-grid">
            <div class="panel stack-v">
              <div class="panel-header" style="margin-bottom:0">
                <h2 class="panel-title">Entrada & Noise Gate</h2>
                <button id="btn-cal-mic-toggle" class="btn ${live ? 'btn-success' : 'btn-primary'}" type="button">
                  ${live ? 'Microfone Ativo' : 'Ligar Microfone'}
                </button>
              </div>

              <div class="field">
                <label for="cal-device-select">Dispositivo de Entrada</label>
                <div style="display:flex;gap:8px">
                  <select id="cal-device-select" class="select" style="flex:1">
                    <option value="">Microfone Padrão do Sistema</option>
                  </select>
                  <button id="btn-cal-refresh-devs" class="btn btn-sm" type="button">Atualizar</button>
                </div>
              </div>

              <div class="mixer-row">
                <div class="mixer-row-top">
                  <span>Ganho de Entrada</span>
                  <span id="val-cal-gain" class="mono">${cal.gain.toFixed(2)}x</span>
                </div>
                <input id="slider-cal-gain" type="range" min="0.4" max="4.0" step="0.05" value="${cal.gain}" />
              </div>

              <div class="mixer-row">
                <div class="mixer-row-top">
                  <span>Noise Gate (Corte de Ruído)</span>
                  <span id="val-cal-gate" class="mono">${cal.noiseGate.toFixed(3)}</span>
                </div>
                <input id="slider-cal-gate" type="range" min="0.004" max="0.12" step="0.002" value="${cal.noiseGate}" />
              </div>

              <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
                <button id="btn-measure-noise" class="btn" type="button">Medir Ruído Ambiente (2s)</button>
                <span id="noise-measure-status" class="muted">Mantenha silêncio ao medir</span>
              </div>

              <div class="field">
                <label>Perfil de Captação da Guitarra</label>
                <div class="profile-cards">
                  ${PROFILES.map(
                    (p) => `
                    <button type="button" class="profile-card ${cal.profile === p.id ? 'is-selected' : ''}" data-profile="${p.id}">
                      <strong style="font-size:13px">${p.title}</strong>
                      <span class="muted" style="font-size:11.5px">${p.desc}</span>
                    </button>
                  `
                  ).join('')}
                </div>
              </div>
            </div>

            <div class="panel stack-v">
              <div class="panel-header" style="margin-bottom:0">
                <h2 class="panel-title">Osciloscópio & Espectro</h2>
                <span id="cal-live-pitch" class="tag is-amber">Nota: --</span>
              </div>
              <canvas id="cal-scope-canvas" class="scope-canvas"></canvas>

              <div class="panel-header" style="margin-bottom:0;margin-top:6px">
                <h2 class="panel-title">Calibração de Latência</h2>
                <span id="val-cal-latency" class="mono tag">${cal.latencyOffsetMs} ms</span>
              </div>
              <p class="muted" style="margin:0">
                Se sentir que as notas pedem para tocar um pouco antes ou depois do som, ajuste o atraso ou use o metrônomo abaixo.
              </p>

              <div class="mixer-row">
                <input id="slider-cal-latency" type="range" min="-150" max="250" step="5" value="${cal.latencyOffsetMs}" />
              </div>

              <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
                <div class="deck-group">
                  <button id="btn-tap-cal-toggle" class="btn" type="button">Iniciar Teste de Batida</button>
                  <button id="btn-tap-cal-hit" class="btn btn-primary" type="button" disabled>Bater no Tempo!</button>
                </div>
                <span id="tap-cal-status" class="muted">Sincronize 4 batidas com o clique</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    this.bindEvents();
  }

  private bindEvents(): void {
    const updateCal = (partial: Partial<AudioCalibration>) => {
      this.deps.audioInput.updateCalibration(partial);
      this.deps.onCalibrationChanged(this.deps.audioInput.getCalibration());
    };

    this.root.querySelector('#btn-cal-mic-toggle')?.addEventListener('click', () => {
      void this.deps.onToggleMic().then(() => {
        void this.refreshDevices();
        this.syncMicBtn();
      });
    });

    this.root.querySelector('#btn-cal-refresh-devs')?.addEventListener('click', () => {
      void this.refreshDevices();
    });

    const devSelect = this.root.querySelector('#cal-device-select') as HTMLSelectElement;
    devSelect.addEventListener('change', () => {
      updateCal({ deviceId: devSelect.value });
      if (this.deps.isMicLive()) {
        void this.deps.audioInput.start();
      }
    });

    const gainSlider = this.root.querySelector('#slider-cal-gain') as HTMLInputElement;
    gainSlider.addEventListener('input', () => {
      const val = Number(gainSlider.value);
      this.root.querySelector('#val-cal-gain')!.textContent = `${val.toFixed(2)}x`;
      updateCal({ gain: val });
    });

    const gateSlider = this.root.querySelector('#slider-cal-gate') as HTMLInputElement;
    gateSlider.addEventListener('input', () => {
      const val = Number(gateSlider.value);
      this.root.querySelector('#val-cal-gate')!.textContent = val.toFixed(3);
      updateCal({ noiseGate: val });
    });

    const measureBtn = this.root.querySelector('#btn-measure-noise') as HTMLButtonElement;
    measureBtn.addEventListener('click', () => {
      if (!this.deps.isMicLive()) {
        this.deps.onToast('Ligue o microfone primeiro para medir o ruído da sala.', 'error');
        return;
      }
      measureBtn.disabled = true;
      const status = this.root.querySelector('#noise-measure-status')!;
      status.textContent = 'Medindo 2 segundos em silêncio...';
      void this.deps.audioInput
        .measureNoiseFloor(2000)
        .then((res) => {
          gateSlider.value = String(res.recommendedGate);
          this.root.querySelector('#val-cal-gate')!.textContent = res.recommendedGate.toFixed(3);
          updateCal({ noiseGate: res.recommendedGate });
          status.textContent = `Ruído: ${res.noiseFloorRms.toFixed(4)} → Gate em ${res.recommendedGate.toFixed(3)}`;
          this.deps.onToast('Noise Gate calibrado automaticamente!', 'success');
        })
        .finally(() => {
          measureBtn.disabled = false;
        });
    });

    this.root.querySelectorAll('.profile-card').forEach((card) => {
      card.addEventListener('click', () => {
        const prof = (card as HTMLElement).dataset.profile as AudioProfile;
        updateCal({ profile: prof });
        this.root.querySelectorAll('.profile-card').forEach((c) => {
          c.classList.toggle('is-selected', c === card);
        });
      });
    });

    const latSlider = this.root.querySelector('#slider-cal-latency') as HTMLInputElement;
    latSlider.addEventListener('input', () => {
      const val = Number(latSlider.value);
      this.root.querySelector('#val-cal-latency')!.textContent = `${val} ms`;
      updateCal({ latencyOffsetMs: val });
    });

    // Teste de latência por batida
    const toggleTapBtn = this.root.querySelector('#btn-tap-cal-toggle') as HTMLButtonElement;
    const hitTapBtn = this.root.querySelector('#btn-tap-cal-hit') as HTMLButtonElement;
    const tapStatus = this.root.querySelector('#tap-cal-status')!;

    toggleTapBtn.addEventListener('click', () => {
      if (this.tapRunning) {
        this.stopTapCalibration();
        toggleTapBtn.textContent = 'Iniciar Teste de Batida';
        hitTapBtn.disabled = true;
      } else {
        void this.startTapCalibration(toggleTapBtn, hitTapBtn, tapStatus);
      }
    });

    hitTapBtn.addEventListener('click', () => {
      if (!this.tapRunning) return;
      const now = performance.now();
      const beatInterval = 600; // 100 BPM
      const prevBeat = this.tapNextBeatMs - beatInterval;
      const diffPrev = now - prevBeat;
      const diffNext = now - this.tapNextBeatMs;
      const closestDelta = Math.abs(diffPrev) < Math.abs(diffNext) ? diffPrev : diffNext;
      this.tapDeltas.push(closestDelta);
      tapStatus.textContent = `Batida ${this.tapDeltas.length}/4 (${Math.round(closestDelta)} ms)`;

      if (this.tapDeltas.length >= 4) {
        const avg = Math.round(
          this.tapDeltas.reduce((s, d) => s + d, 0) / this.tapDeltas.length
        );
        const clamped = Math.max(-150, Math.min(250, avg));
        latSlider.value = String(clamped);
        this.root.querySelector('#val-cal-latency')!.textContent = `${clamped} ms`;
        updateCal({ latencyOffsetMs: clamped });
        tapStatus.textContent = `Latência calibrada: ${clamped} ms`;
        this.stopTapCalibration();
        toggleTapBtn.textContent = 'Iniciar Teste de Batida';
        hitTapBtn.disabled = true;
        this.deps.onToast(`Latência ajustada para ${clamped} ms!`, 'success');
      }
    });
  }

  private async startTapCalibration(
    toggleBtn: HTMLButtonElement,
    hitBtn: HTMLButtonElement,
    status: Element
  ): Promise<void> {
    const ctx = await this.deps.audioInput.ensureResumed();
    if (!this.synth) this.synth = new GuitarSynth(ctx);
    this.tapDeltas = [];
    this.tapRunning = true;
    toggleBtn.textContent = 'Parar Teste';
    hitBtn.disabled = false;
    status.textContent = 'Ouça o clique e aperte "Bater no Tempo!" 4 vezes';

    const fireBeat = () => {
      if (!this.tapRunning) return;
      this.synth?.playMetronomeClick(true, ctx.currentTime, 0.45);
      this.tapNextBeatMs = performance.now() + 600;
    };
    fireBeat();
    this.tapTimerId = window.setInterval(fireBeat, 600);
  }

  private stopTapCalibration(): void {
    this.tapRunning = false;
    if (this.tapTimerId !== null) {
      window.clearInterval(this.tapTimerId);
      this.tapTimerId = null;
    }
  }

  private syncMicBtn(): void {
    const btn = this.root.querySelector('#btn-cal-mic-toggle');
    if (!btn) return;
    const live = this.deps.isMicLive();
    btn.textContent = live ? 'Microfone Ativo' : 'Ligar Microfone';
    btn.classList.toggle('btn-success', live);
    btn.classList.toggle('btn-primary', !live);
  }

  private startVisualizer(): void {
    const draw = () => {
      const canvas = this.root.querySelector('#cal-scope-canvas') as HTMLCanvasElement | null;
      const pitchTag = this.root.querySelector('#cal-live-pitch');
      if (canvas) {
        this.drawScope(canvas);
      }
      if (pitchTag) {
        const frame = this.deps.audioInput.getLatestFrame();
        if (frame && frame.gateOpen && frame.freq) {
          pitchTag.textContent = `${frame.freq.toFixed(1)} Hz (RMS ${frame.rms.toFixed(3)})`;
        } else if (frame) {
          pitchTag.textContent = `Silêncio (RMS ${frame.rms.toFixed(3)})`;
        } else {
          pitchTag.textContent = 'Microfone desligado';
        }
      }
      this.rafId = window.requestAnimationFrame(draw);
    };
    this.rafId = window.requestAnimationFrame(draw);
  }

  private drawScope(canvas: HTMLCanvasElement): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(240, Math.floor(rect.width));
    const h = Math.max(120, Math.floor(rect.height));
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Linha central
    ctx.strokeStyle = '#1E2532';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    const hasWave = this.deps.audioInput.getWaveform(this.waveBuf);
    const hasSpec = this.deps.audioInput.getSpectrum(this.specBuf);

    if (hasSpec) {
      // Barras sutis de espectro FFT (primeiros 180 bins = até ~1kHz)
      const bars = 90;
      const bw = w / bars;
      ctx.fillStyle = 'rgba(14, 165, 233, 0.25)';
      for (let i = 0; i < bars; i++) {
        const db = this.specBuf[i + 2];
        const norm = Math.max(0, Math.min(1, (db + 100) / 80));
        const bh = norm * (h * 0.85);
        ctx.fillRect(i * bw, h - bh, bw - 1, bh);
      }
    }

    if (hasWave) {
      ctx.beginPath();
      for (let i = 0; i < this.waveBuf.length; i++) {
        const x = (i / (this.waveBuf.length - 1)) * w;
        const y = h / 2 + this.waveBuf[i] * (h * 0.44);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = '#F59E0B';
      ctx.lineWidth = 2;
      ctx.stroke();
    } else {
      ctx.fillStyle = '#64748B';
      ctx.font = '500 12px "Inter", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Ligue o microfone para visualizar a forma de onda e o espectro', w / 2, h / 2 - 8);
    }
  }

  destroy(): void {
    this.stopTapCalibration();
    if (this.rafId !== null) window.cancelAnimationFrame(this.rafId);
  }
}
