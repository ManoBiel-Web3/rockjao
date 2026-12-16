import { AudioInputEngine } from './audio/audioInputEngine';
import { BackingTrackPlayer } from './audio/backingTrackPlayer';
import type { AppViewId, AudioFrame, TabChart } from './core/types';
import { GameEngine } from './game/gameEngine';
import { VirtualGuitarInput } from './game/virtualGuitarInput';
import {
  getSelectedSongId,
  listAllSongs,
  loadCalibration,
  saveCalibration,
  setSelectedSongId,
} from './storage/songLibrary';
import { CalibrationView } from './ui/calibrationView';
import { LibraryView } from './ui/libraryView';
import { PlayView } from './ui/playView';
import { TabEditorView } from './ui/tabEditorView';
import { TunerView } from './ui/tunerView';

interface DestroyableView {
  destroy?: () => void;
}

class RockJaoApp {
  private root: HTMLElement;
  private viewHost!: HTMLElement;
  private toastHost!: HTMLElement;

  private audioInput: AudioInputEngine;
  private backingPlayer = new BackingTrackPlayer();
  private virtualInput = new VirtualGuitarInput();
  private gameEngine: GameEngine;

  private currentViewId: AppViewId = 'play';
  private activeView: DestroyableView | null = null;
  private playViewRef: PlayView | null = null;
  private editorSeedChart: TabChart | undefined;

  constructor(root: HTMLElement) {
    this.root = root;
    const cal = loadCalibration();
    this.audioInput = new AudioInputEngine(cal);

    const songs = listAllSongs();
    const initialId = getSelectedSongId();
    const initialChart = songs.find((s) => s.id === initialId) ?? songs[0];

    this.gameEngine = new GameEngine({
      initialChart,
      audioInput: this.audioInput,
      backingPlayer: this.backingPlayer,
      virtualInput: this.virtualInput,
      onSnapshot: (snap) => {
        this.playViewRef?.updateSnapshot(snap);
      },
      onFinish: (snap) => {
        this.playViewRef?.showFinishModal(snap);
      },
      onToast: (msg) => {
        this.showToast(msg, 'info');
      },
    });

    this.audioInput.subscribe((frame) => this.updateTopbarVu(frame));
    this.renderShell();
    this.navigate('play');
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <header class="topbar">
        <div class="brand">
          <div class="brand-mark">RJ</div>
          <h1 class="brand-title">RockJão</h1>
          <span class="brand-sub">Treinador 3D de Guitarra</span>
        </div>

        <nav class="nav-tabs" aria-label="Navegação principal">
          <button id="nav-play" class="nav-tab is-active" data-view="play" type="button">Tocar</button>
          <button id="nav-library" class="nav-tab" data-view="library" type="button">Biblioteca & Importar</button>
          <button id="nav-editor" class="nav-tab" data-view="editor" type="button">Editor de Tab</button>
          <button id="nav-tuner" class="nav-tab" data-view="tuner" type="button">Afinador</button>
          <button id="nav-calibration" class="nav-tab" data-view="calibration" type="button">Calibrar Áudio</button>
        </nav>

        <div class="topbar-right">
          <button id="btn-topbar-mic" class="mic-status-btn" type="button" title="Ligar ou desligar o microfone">
            <span id="topbar-mic-dot" class="mic-dot"></span>
            <span id="topbar-mic-label">Mic Off</span>
            <span class="vu-mini"><span id="topbar-vu-fill" class="vu-mini-fill"></span></span>
          </button>
        </div>
      </header>

      <main id="view-host" class="view-root"></main>
      <div id="toast-container" class="toast-container"></div>
    `;

    this.viewHost = this.root.querySelector('#view-host') as HTMLElement;
    this.toastHost = this.root.querySelector('#toast-container') as HTMLElement;

    this.root.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const view = (btn as HTMLElement).dataset.view as AppViewId;
        this.navigate(view);
      });
    });

    this.root.querySelector('#btn-topbar-mic')?.addEventListener('click', () => {
      void this.toggleMic();
    });
  }

  private updateTopbarStatus(): void {
    const dot = this.root.querySelector('#topbar-mic-dot');
    const lbl = this.root.querySelector('#topbar-mic-label');
    if (!dot || !lbl) return;

    const live = this.audioInput.isRunning();
    const sim = this.virtualInput.isEnabled();
    dot.classList.toggle('is-live', live);
    dot.classList.toggle('is-sim', !live && sim);
    lbl.textContent = live ? 'Mic Ativo' : sim ? 'Simulador' : 'Mic Off';
  }

  private updateTopbarVu(frame: AudioFrame): void {
    const fill = this.root.querySelector('#topbar-vu-fill') as HTMLElement | null;
    if (!fill) return;
    const pct = Math.min(100, Math.round(frame.rms * 420));
    fill.style.width = `${pct}%`;
  }

  async toggleMic(): Promise<void> {
    if (this.audioInput.isRunning()) {
      await this.audioInput.stop();
      this.showToast('Microfone desligado.');
    } else {
      try {
        await this.audioInput.start();
        this.showToast('Microfone conectado! Pode tocar sua guitarra.', 'success');
      } catch (err) {
        this.showToast(
          err instanceof Error ? err.message : 'Não foi possível acessar o microfone.',
          'error'
        );
      }
    }
    this.updateTopbarStatus();
    this.playViewRef?.syncMicButton();
  }

  navigate(viewId: AppViewId): void {
    if (this.currentViewId === 'play' && viewId !== 'play') {
      this.gameEngine.pause();
    }

    this.activeView?.destroy?.();
    this.activeView = null;
    this.playViewRef = null;
    this.currentViewId = viewId;

    this.root.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.classList.toggle('is-active', (btn as HTMLElement).dataset.view === viewId);
    });

    if (viewId === 'play') {
      const pv = new PlayView(this.viewHost, {
        engine: this.gameEngine,
        virtualInput: this.virtualInput,
        onToggleMic: () => this.toggleMic(),
        isMicLive: () => this.audioInput.isRunning(),
        onOpenLibrary: () => this.navigate('library'),
        onToast: (m, k) => {
          this.updateTopbarStatus();
          this.showToast(m, k);
        },
      });
      this.activeView = pv;
      this.playViewRef = pv;
    } else if (viewId === 'library') {
      this.activeView = new LibraryView(this.viewHost, {
        getSelectedSongId: () => this.gameEngine.getChart().id,
        onSelectSong: (chart, autoPlay) => {
          setSelectedSongId(chart.id);
          this.gameEngine.setChart(chart);
          this.navigate('play');
          if (autoPlay) {
            void this.gameEngine.play();
          }
        },
        onEditSong: (chart) => {
          this.editorSeedChart = chart;
          this.navigate('editor');
        },
        backingPlayer: this.backingPlayer,
        audioInput: this.audioInput,
        onToast: (m, k) => this.showToast(m, k),
      });
    } else if (viewId === 'editor') {
      const seed = this.editorSeedChart;
      this.editorSeedChart = undefined;
      this.activeView = new TabEditorView(
        this.viewHost,
        {
          audioInput: this.audioInput,
          onPlayChart: (chart) => {
            setSelectedSongId(chart.id);
            this.gameEngine.setChart(chart);
            this.navigate('play');
            void this.gameEngine.play();
          },
          onToast: (m, k) => this.showToast(m, k),
        },
        seed
      );
    } else if (viewId === 'tuner') {
      this.activeView = new TunerView(this.viewHost, {
        audioInput: this.audioInput,
        onToggleMic: () => this.toggleMic(),
        isMicLive: () => this.audioInput.isRunning(),
      });
    } else if (viewId === 'calibration') {
      this.activeView = new CalibrationView(this.viewHost, {
        audioInput: this.audioInput,
        onCalibrationChanged: (cal) => saveCalibration(cal),
        onToggleMic: () => this.toggleMic(),
        isMicLive: () => this.audioInput.isRunning(),
        onToast: (m, k) => this.showToast(m, k),
      });
    }

    this.updateTopbarStatus();
  }

  showToast(message: string, kind: 'info' | 'success' | 'error' = 'info'): void {
    const el = document.createElement('div');
    el.className = `toast ${kind === 'error' ? 'is-error' : kind === 'success' ? 'is-success' : ''}`;
    el.textContent = message;
    this.toastHost.appendChild(el);
    window.setTimeout(() => {
      el.remove();
    }, 3400);
  }
}

const mount = document.querySelector('#app');
if (mount) {
  new RockJaoApp(mount as HTMLElement);
}
