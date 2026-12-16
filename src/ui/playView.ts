import type { GameSnapshot, TabChart } from '../core/types';
import type { GameEngine } from '../game/gameEngine';
import type { VirtualGuitarInput } from '../game/virtualGuitarInput';
import { HighwayRenderer } from '../renderer/highwayRenderer';
import { MiniTabStrip } from '../renderer/miniTabStrip';

export interface PlayViewDeps {
  engine: GameEngine;
  virtualInput: VirtualGuitarInput;
  onToggleMic: () => Promise<void>;
  isMicLive: () => boolean;
  onOpenLibrary: () => void;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

export class PlayView {
  private root: HTMLElement;
  private deps: PlayViewDeps;
  private renderer!: HighwayRenderer;
  private miniTab!: MiniTabStrip;
  private rafRenderId: number | null = null;
  private showMiniTab = false;
  private lastSnap: GameSnapshot;

  constructor(container: HTMLElement, deps: PlayViewDeps) {
    this.root = container;
    this.deps = deps;
    this.lastSnap = deps.engine.buildSnapshot();
    this.renderDom();
    this.startRenderLoop();
  }

  private renderDom(): void {
    const chart = this.deps.engine.getChart();
    const rep = this.deps.engine.repeater.getConfig();
    const mixer = this.deps.engine.getMixer();

    this.root.innerHTML = `
      <div class="play-layout">
        <div class="highway-stage">
          <canvas id="highway-canvas" class="highway-canvas"></canvas>

          <div class="play-hud">
            <div class="hud-song-card">
              <div class="hud-song-title">
                <span id="hud-song-title"></span>
              </div>
              <div class="hud-song-meta">
                <span id="hud-song-artist"></span>
                <span>•</span>
                <span id="hud-song-bpm" class="mono"></span>
                <span>•</span>
                <span id="hud-song-tuning"></span>
              </div>
            </div>

            <div class="hud-metrics">
              <div class="hud-stat">
                <div class="hud-stat-label">Pontos</div>
                <div id="hud-score" class="hud-stat-val">0</div>
              </div>
              <div class="hud-stat">
                <div class="hud-stat-label">Combo</div>
                <div id="hud-streak" class="hud-stat-val is-amber">0x <small style="font-size:12px;color:#94a3b8">(1x)</small></div>
              </div>
              <div class="hud-stat">
                <div class="hud-stat-label">Precisão</div>
                <div id="hud-accuracy" class="hud-stat-val">100%</div>
              </div>
            </div>
          </div>

          <div id="sim-hint-banner" class="sim-hint-banner ${this.deps.virtualInput.isEnabled() ? 'is-visible' : ''}">
            <strong>Simulador Ativo:</strong> Aperte <kbd class="tag">Espaço</kbd> ou <kbd class="tag">J</kbd> para tocar a nota/acorde atual (<kbd class="tag">1–6</kbd> cordas soltas)
          </div>

          <div class="hud-detected-pill">
            <div>
              <div class="hud-stat-label">Nota Ouvida</div>
              <div id="hud-detected-hint" class="muted" style="font-size:11px">Toque sua guitarra</div>
            </div>
            <div id="hud-detected-note" class="hud-detected-note">--</div>
          </div>

          <div id="hud-progress-bar" class="hud-progress-bar" title="Clique para avançar na música">
            <div id="hud-progress-fill" class="hud-progress-fill"></div>
          </div>
        </div>

        <div id="minitab-container" class="minitab-container ${this.showMiniTab ? 'is-open' : ''}">
          <canvas id="minitab-canvas" class="minitab-canvas"></canvas>
        </div>

        <div class="play-deck">
          <div class="deck-group">
            <button id="btn-play-pause" class="btn btn-primary" type="button">Tocar</button>
            <button id="btn-stop-restart" class="btn" type="button">Reiniciar</button>
            <button id="btn-change-song" class="btn" type="button">Trocar Música</button>
            <div class="deck-divider"></div>
            <button id="btn-quick-mic" class="btn" type="button">Ligar Microfone</button>
            <button id="btn-simulator" class="btn btn-toggle ${this.deps.virtualInput.isEnabled() ? 'is-on' : ''}" type="button" title="Testar sem microfone usando o teclado">
              Simulador Teclado
            </button>
          </div>

          <div class="deck-group">
            <div class="speed-control" title="Velocidade no Riff Repeater">
              <span>Vel:</span>
              <input id="slider-speed" type="range" min="25" max="100" step="5" value="${Math.round(rep.speed * 100)}" />
              <strong id="label-speed" class="mono">${Math.round(rep.speed * 100)}%</strong>
            </div>

            <button id="btn-wait-mode" class="btn btn-toggle ${rep.waitMode ? 'is-on' : ''}" type="button" title="Pausa a pista até você acertar a nota/acorde">
              Wait Mode
            </button>

            <button id="btn-loop-toggle" class="btn btn-toggle ${rep.enabled ? 'is-on' : ''}" type="button" title="Repetir entre os compassos A e B">
              Loop A-B
            </button>

            <div class="loop-inputs">
              <span>C.</span>
              <input id="input-loop-start" class="input" type="number" min="1" max="${Math.max(1, chart.measures.length)}" value="${rep.startMeasure + 1}" />
              <span>até</span>
              <input id="input-loop-end" class="input" type="number" min="1" max="${Math.max(1, chart.measures.length)}" value="${rep.endMeasure + 1}" />
            </div>

            <div class="deck-divider"></div>
            <button id="btn-invert-strings" class="btn btn-toggle is-on" type="button" title="Alternar ordem das cordas (Rocksmith vs Tab tradicional)">
              Cordas: Rocksmith
            </button>
            <button id="btn-minitab" class="btn btn-toggle ${this.showMiniTab ? 'is-on' : ''}" type="button">
              Mini-Tab
            </button>
            <button id="btn-mixer" class="btn" type="button">Mixer</button>
          </div>

          <div id="mixer-popover" class="mixer-popover">
            <div class="panel-header" style="margin-bottom:0">
              <strong style="font-family:var(--font-display)">Mixer de Referência</strong>
              <button id="btn-close-mixer" class="btn btn-sm" type="button">Fechar</button>
            </div>
            <div class="muted" style="font-size:11.5px">
              Use fones de ouvido se ligar o Guia ou Backing Track para não dar retorno no microfone.
            </div>
            <div class="mixer-row">
              <div class="mixer-row-top">
                <span>Guitarra Guia (Sintetizada)</span>
                <span id="val-guide-vol" class="mono">${Math.round(mixer.guideVolume * 100)}%</span>
              </div>
              <input id="slider-guide-vol" type="range" min="0" max="100" value="${Math.round(mixer.guideVolume * 100)}" />
            </div>
            <div class="mixer-row">
              <div class="mixer-row-top">
                <span>Metrônomo</span>
                <span id="val-metro-vol" class="mono">${Math.round(mixer.metronomeVolume * 100)}%</span>
              </div>
              <input id="slider-metro-vol" type="range" min="0" max="100" value="${Math.round(mixer.metronomeVolume * 100)}" />
            </div>
            <div class="mixer-row">
              <div class="mixer-row-top">
                <span>Backing Track (MP3/WAV)</span>
                <span id="val-backing-vol" class="mono">${Math.round(mixer.backingVolume * 100)}%</span>
              </div>
              <input id="slider-backing-vol" type="range" min="0" max="100" value="${Math.round(mixer.backingVolume * 100)}" />
            </div>
          </div>
        </div>
      </div>

      <div id="summary-modal" class="modal-backdrop">
        <div class="modal-card">
          <div class="panel-header">
            <h2 class="panel-title" style="font-size:20px">Fim da Execução!</h2>
            <span id="summary-song-badge" class="tag is-amber"></span>
          </div>
          <p class="muted" style="margin:0">Confira seu desempenho nessa passada:</p>
          <div class="summary-grid">
            <div class="summary-box">
              <div class="summary-box-label">Pontuação</div>
              <div id="sum-score" class="summary-box-value" style="color:var(--accent-amber)">0</div>
            </div>
            <div class="summary-box">
              <div class="summary-box-label">Precisão</div>
              <div id="sum-accuracy" class="summary-box-value">100%</div>
            </div>
            <div class="summary-box">
              <div class="summary-box-label">Maior Combo</div>
              <div id="sum-streak" class="summary-box-value">0</div>
            </div>
            <div class="summary-box">
              <div class="summary-box-label">Acertos / Erros</div>
              <div id="sum-breakdown" class="summary-box-value" style="font-size:15px">0P / 0B / 0E</div>
            </div>
          </div>
          <div class="deck-group" style="justify-content:flex-end">
            <button id="btn-sum-close" class="btn" type="button">Fechar</button>
            <button id="btn-sum-replay" class="btn btn-primary" type="button">Tocar Novamente</button>
          </div>
        </div>
      </div>
    `;

    const hwCanvas = this.root.querySelector('#highway-canvas') as HTMLCanvasElement;
    const mtCanvas = this.root.querySelector('#minitab-canvas') as HTMLCanvasElement;
    this.renderer = new HighwayRenderer(hwCanvas);
    this.miniTab = new MiniTabStrip(mtCanvas);

    this.bindEvents();
    this.updateChartHeader(chart);
    this.updateSnapshot(this.lastSnap);
  }

  private bindEvents(): void {
    const q = <T extends HTMLElement>(sel: string) => this.root.querySelector(sel) as T;

    q<HTMLButtonElement>('#btn-play-pause').addEventListener('click', () => {
      const st = this.deps.engine.getState();
      if (st === 'playing' || st === 'countdown' || st === 'waiting') {
        this.deps.engine.pause();
      } else {
        void this.deps.engine.play();
      }
    });

    q<HTMLButtonElement>('#btn-stop-restart').addEventListener('click', () => {
      this.deps.engine.stop();
      this.renderer.resetEffects();
    });

    q<HTMLButtonElement>('#btn-change-song').addEventListener('click', () => {
      this.deps.onOpenLibrary();
    });

    q<HTMLButtonElement>('#btn-quick-mic').addEventListener('click', () => {
      void this.deps.onToggleMic().then(() => this.syncMicButton());
    });

    q<HTMLButtonElement>('#btn-simulator').addEventListener('click', () => {
      const next = !this.deps.virtualInput.isEnabled();
      this.deps.virtualInput.setEnabled(next);
      this.syncSimulatorButton();
      if (next) {
        this.deps.onToast('Simulador ativo: use Espaço ou J para acertar notas!');
      }
    });

    const speedSlider = q<HTMLInputElement>('#slider-speed');
    speedSlider.addEventListener('input', () => {
      const val = Number(speedSlider.value) / 100;
      this.deps.engine.repeater.update({ speed: val }, this.deps.engine.getChart());
      q('#label-speed').textContent = `${speedSlider.value}%`;
    });

    q<HTMLButtonElement>('#btn-wait-mode').addEventListener('click', (e) => {
      const curr = this.deps.engine.repeater.getConfig().waitMode;
      this.deps.engine.repeater.update({ waitMode: !curr }, this.deps.engine.getChart());
      (e.currentTarget as HTMLElement).classList.toggle('is-on', !curr);
    });

    q<HTMLButtonElement>('#btn-loop-toggle').addEventListener('click', (e) => {
      const curr = this.deps.engine.repeater.getConfig().enabled;
      this.deps.engine.repeater.update({ enabled: !curr }, this.deps.engine.getChart());
      (e.currentTarget as HTMLElement).classList.toggle('is-on', !curr);
    });

    const startInput = q<HTMLInputElement>('#input-loop-start');
    const endInput = q<HTMLInputElement>('#input-loop-end');
    const updateLoopRange = () => {
      const s = Math.max(0, (Number(startInput.value) || 1) - 1);
      const e = Math.max(s, (Number(endInput.value) || 1) - 1);
      const updated = this.deps.engine.repeater.update(
        { startMeasure: s, endMeasure: e },
        this.deps.engine.getChart()
      );
      startInput.value = String(updated.startMeasure + 1);
      endInput.value = String(updated.endMeasure + 1);
    };
    startInput.addEventListener('change', updateLoopRange);
    endInput.addEventListener('change', updateLoopRange);

    q<HTMLButtonElement>('#btn-invert-strings').addEventListener('click', (e) => {
      const next = !this.renderer.getInvertStrings();
      this.renderer.setInvertStrings(next);
      const btn = e.currentTarget as HTMLButtonElement;
      btn.textContent = next ? 'Cordas: Rocksmith' : 'Cordas: Tab Clássica';
      btn.classList.toggle('is-on', next);
    });

    q<HTMLButtonElement>('#btn-minitab').addEventListener('click', (e) => {
      this.showMiniTab = !this.showMiniTab;
      (e.currentTarget as HTMLElement).classList.toggle('is-on', this.showMiniTab);
      q('#minitab-container').classList.toggle('is-open', this.showMiniTab);
    });

    const mixerPopover = q('#mixer-popover');
    q<HTMLButtonElement>('#btn-mixer').addEventListener('click', () => {
      mixerPopover.classList.toggle('is-open');
    });
    q<HTMLButtonElement>('#btn-close-mixer').addEventListener('click', () => {
      mixerPopover.classList.remove('is-open');
    });

    const bindVol = (sliderId: string, labelId: string, key: 'guideVolume' | 'metronomeVolume' | 'backingVolume') => {
      const slider = q<HTMLInputElement>(sliderId);
      slider.addEventListener('input', () => {
        q(labelId).textContent = `${slider.value}%`;
        this.deps.engine.setMixer({ [key]: Number(slider.value) / 100 });
      });
    };
    bindVol('#slider-guide-vol', '#val-guide-vol', 'guideVolume');
    bindVol('#slider-metro-vol', '#val-metro-vol', 'metronomeVolume');
    bindVol('#slider-backing-vol', '#val-backing-vol', 'backingVolume');

    q('#hud-progress-bar').addEventListener('click', (e: MouseEvent) => {
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      this.deps.engine.seek(frac * this.deps.engine.getChart().durationSec);
    });

    q<HTMLButtonElement>('#btn-sum-close').addEventListener('click', () => {
      q('#summary-modal').classList.remove('is-open');
    });
    q<HTMLButtonElement>('#btn-sum-replay').addEventListener('click', () => {
      q('#summary-modal').classList.remove('is-open');
      this.deps.engine.stop();
      this.renderer.resetEffects();
      void this.deps.engine.play();
    });

    this.syncMicButton();
    this.syncSimulatorButton();
  }

  syncMicButton(): void {
    const btn = this.root.querySelector('#btn-quick-mic');
    if (!btn) return;
    const live = this.deps.isMicLive();
    btn.textContent = live ? 'Microfone Ativo' : 'Ligar Microfone';
    btn.classList.toggle('btn-success', live);
  }

  syncSimulatorButton(): void {
    const active = this.deps.virtualInput.isEnabled();
    this.root.querySelector('#btn-simulator')?.classList.toggle('is-on', active);
    this.root.querySelector('#sim-hint-banner')?.classList.toggle('is-visible', active);
  }

  updateChartHeader(chart: TabChart): void {
    const q = (id: string) => this.root.querySelector(id);
    if (!q('#hud-song-title')) return;
    q('#hud-song-title')!.textContent = chart.title;
    q('#hud-song-artist')!.textContent = chart.artist;
    q('#hud-song-bpm')!.textContent = `${Math.round(chart.bpm)} BPM`;
    q('#hud-song-tuning')!.textContent = chart.tuningName;

    const startInput = q('#input-loop-start') as HTMLInputElement | null;
    const endInput = q('#input-loop-end') as HTMLInputElement | null;
    const rep = this.deps.engine.repeater.getConfig();
    if (startInput && endInput) {
      startInput.max = String(Math.max(1, chart.measures.length));
      endInput.max = String(Math.max(1, chart.measures.length));
      startInput.value = String(rep.startMeasure + 1);
      endInput.value = String(rep.endMeasure + 1);
    }
    this.renderer.resetEffects();
  }

  updateSnapshot(snap: GameSnapshot): void {
    this.lastSnap = snap;
    const q = (id: string) => this.root.querySelector(id);
    const playBtn = q('#btn-play-pause');
    if (playBtn) {
      playBtn.textContent =
        snap.state === 'playing' || snap.state === 'countdown' || snap.state === 'waiting'
          ? 'Pausar'
          : 'Tocar';
    }

    const scoreEl = q('#hud-score');
    const streakEl = q('#hud-streak');
    const accEl = q('#hud-accuracy');
    const detNote = q('#hud-detected-note');
    const detHint = q('#hud-detected-hint');
    const progFill = q('#hud-progress-fill') as HTMLElement | null;

    if (scoreEl) scoreEl.textContent = snap.stats.score.toLocaleString('pt-BR');
    if (streakEl) {
      streakEl.innerHTML = `${snap.stats.streak} <small style="font-size:12px;color:#94a3b8">(${snap.stats.multiplier}x)</small>`;
    }
    if (accEl) accEl.textContent = `${snap.stats.accuracy}%`;
    if (detNote) detNote.textContent = snap.detectedNoteName || '--';
    if (detHint) detHint.textContent = snap.pitchHint || 'Aguardando guitarra';

    const dur = Math.max(1, this.deps.engine.getChart().durationSec);
    if (progFill) {
      progFill.style.width = `${Math.min(100, Math.max(0, (snap.songTimeSec / dur) * 100))}%`;
    }
  }

  showFinishModal(snap: GameSnapshot): void {
    const modal = this.root.querySelector('#summary-modal');
    if (!modal) return;
    this.root.querySelector('#summary-song-badge')!.textContent = this.deps.engine.getChart().title;
    this.root.querySelector('#sum-score')!.textContent = snap.stats.score.toLocaleString('pt-BR');
    this.root.querySelector('#sum-accuracy')!.textContent = `${snap.stats.accuracy}%`;
    this.root.querySelector('#sum-streak')!.textContent = String(snap.stats.maxStreak);
    this.root.querySelector('#sum-breakdown')!.textContent =
      `${snap.stats.perfectCount}P / ${snap.stats.goodCount}B / ${snap.stats.missCount}E`;
    modal.classList.add('is-open');
  }

  private startRenderLoop(): void {
    const draw = () => {
      const chart = this.deps.engine.getChart();
      const snap = this.deps.engine.buildSnapshot();
      this.renderer.render(chart, snap, this.deps.engine.getHitDetector());
      if (this.showMiniTab) {
        this.miniTab.render(chart, snap.songTimeSec, this.deps.engine.getHitDetector());
      }
      this.rafRenderId = window.requestAnimationFrame(draw);
    };
    this.rafRenderId = window.requestAnimationFrame(draw);
  }

  destroy(): void {
    if (this.rafRenderId !== null) {
      window.cancelAnimationFrame(this.rafRenderId);
      this.rafRenderId = null;
    }
  }
}
