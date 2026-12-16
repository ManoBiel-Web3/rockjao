import type { AudioInputEngine } from '../audio/audioInputEngine';
import type { BackingTrackPlayer } from '../audio/backingTrackPlayer';
import type { GuitarSynth } from '../audio/guitarSynth';
import { beatToSeconds, freqToNoteInfo } from '../core/musicTheory';
import type {
  AudioFrame,
  ChartEvent,
  GameSnapshot,
  GameState,
  TabChart,
} from '../core/types';
import { HitDetector } from './hitDetector';
import { RiffRepeater } from './riffRepeater';
import type { VirtualGuitarInput } from './virtualGuitarInput';

export interface MixerSettings {
  guideVolume: number;
  metronomeVolume: number;
  backingVolume: number;
}

export class GameEngine {
  private audioInput: AudioInputEngine;
  private backingPlayer: BackingTrackPlayer;
  private virtualInput: VirtualGuitarInput;
  private synth: GuitarSynth | null = null;

  private chart: TabChart;
  private hitDetector: HitDetector;
  readonly repeater = new RiffRepeater();

  private state: GameState = 'idle';
  private songTimeSec = 0;
  private countdownRemainingSec = 0;
  private countdownBeat = 0;
  private waitingEvent: ChartEvent | null = null;

  private mixer: MixerSettings = {
    guideVolume: 0.42,
    metronomeVolume: 0.28,
    backingVolume: 0.65,
  };

  private scheduledEventIdx = 0;
  private lastScheduledMetronomeBeat = -1;
  private lastLoopPassIndex = 0;

  private rafId: number | null = null;
  private lastPerfMs = 0;

  private activeAnchorFret = 0;
  private detectedMidi: number | null = null;
  private detectedCents = 0;
  private detectedNoteName = '--';
  private pitchHint = '';
  private detectedExpireMs = 0;

  private unsubscribeAudio: (() => void) | null = null;
  private onSnapshot?: (snap: GameSnapshot) => void;
  private onFinish?: (snap: GameSnapshot) => void;
  private onToast?: (msg: string) => void;

  constructor(opts: {
    initialChart: TabChart;
    audioInput: AudioInputEngine;
    backingPlayer: BackingTrackPlayer;
    virtualInput: VirtualGuitarInput;
    onSnapshot?: (snap: GameSnapshot) => void;
    onFinish?: (snap: GameSnapshot) => void;
    onToast?: (msg: string) => void;
  }) {
    this.chart = opts.initialChart;
    this.audioInput = opts.audioInput;
    this.backingPlayer = opts.backingPlayer;
    this.virtualInput = opts.virtualInput;
    this.onSnapshot = opts.onSnapshot;
    this.onFinish = opts.onFinish;
    this.onToast = opts.onToast;

    this.hitDetector = new HitDetector(this.chart);
    this.repeater.syncToChart(this.chart);

    this.unsubscribeAudio = this.audioInput.subscribe((frame) => {
      this.handleAudioFrame(frame);
    });

    this.virtualInput.onFrame((frame) => {
      this.handleAudioFrame(frame);
    });

    this.virtualInput.setProviders({
      getTuning: () => this.chart.tuning,
      getTargetEvent: () => this.findVirtualTargetEvent(),
      playSyntheticTone: (midis) => {
        void this.ensureSynth().then((synth) => {
          if (midis.length === 1) synth.playNote(midis[0], 0.4, undefined, 0.32);
          else {
            synth.playChord(
              midis.map((m, idx) => ({ string: idx + 1, fret: 0, midi: m, durationSec: 0.45 })),
              undefined,
              0.32
            );
          }
        });
      },
    });
  }

  private async ensureSynth(): Promise<GuitarSynth> {
    const ctx = await this.audioInput.ensureResumed();
    if (!this.synth) {
      const mod = await import('../audio/guitarSynth');
      this.synth = new mod.GuitarSynth(ctx);
    }
    return this.synth;
  }

  getChart(): TabChart {
    return this.chart;
  }

  getHitDetector(): HitDetector {
    return this.hitDetector;
  }

  getState(): GameState {
    return this.state;
  }

  getSongTimeSec(): number {
    return this.songTimeSec;
  }

  getMixer(): MixerSettings {
    return { ...this.mixer };
  }

  setMixer(partial: Partial<MixerSettings>): void {
    this.mixer = { ...this.mixer, ...partial };
    this.backingPlayer.setVolume(this.mixer.backingVolume);
  }

  setChart(chart: TabChart): void {
    this.stop();
    this.chart = chart;
    this.hitDetector = new HitDetector(chart);
    this.repeater.syncToChart(chart);
    this.updateAnchorFret(0);
    this.emitSnapshot();
  }

  async play(): Promise<void> {
    await this.ensureSynth();
    const speed = this.repeater.getConfig().speed;
    this.backingPlayer.setSpeed(speed);

    if (this.state === 'finished') {
      this.restartInternal(false);
    }

    if (this.state === 'paused' || this.state === 'waiting') {
      this.state = this.waitingEvent ? 'waiting' : 'playing';
      this.lastPerfMs = performance.now();
      if (this.state === 'playing') {
        this.backingPlayer.play(this.songTimeSec);
      }
      this.startLoop();
      this.emitSnapshot();
      return;
    }

    // Inicia do começo (ou do loop A-B se habilitado) com contagem regressiva de 4 tempos
    const rep = this.repeater.getConfig();
    if (rep.enabled) {
      const bounds = this.repeater.getLoopBounds(this.chart);
      this.songTimeSec = bounds.startTimeSec;
    } else {
      this.songTimeSec = 0;
    }

    this.syncSchedulersToTime(this.songTimeSec);
    const beatSec = 60 / Math.max(40, this.chart.bpm * speed);
    this.countdownRemainingSec = beatSec * 4;
    this.countdownBeat = 4;
    this.state = 'countdown';
    this.lastPerfMs = performance.now();
    this.scheduleCountdownClick(4);
    this.startLoop();
    this.emitSnapshot();
  }

  pause(): void {
    if (this.state !== 'playing' && this.state !== 'countdown' && this.state !== 'waiting') return;
    this.state = 'paused';
    this.backingPlayer.pause();
    this.stopLoop();
    this.emitSnapshot();
  }

  stop(): void {
    this.state = 'idle';
    this.backingPlayer.pause();
    this.stopLoop();
    this.restartInternal(true);
    this.emitSnapshot();
  }

  seek(targetSec: number): void {
    const clamped = Math.max(0, Math.min(this.chart.durationSec, targetSec));
    this.songTimeSec = clamped;
    this.waitingEvent = null;
    this.hitDetector.resetRange(clamped, this.chart.durationSec);
    this.syncSchedulersToTime(clamped);
    this.backingPlayer.seek(clamped);
    this.updateAnchorFret(clamped);
    this.emitSnapshot();
  }

  private restartInternal(resetStats: boolean): void {
    const rep = this.repeater.getConfig();
    this.songTimeSec = rep.enabled ? this.repeater.getLoopBounds(this.chart).startTimeSec : 0;
    this.waitingEvent = null;
    if (resetStats) {
      this.hitDetector.resetAll();
    }
    this.syncSchedulersToTime(this.songTimeSec);
    this.backingPlayer.seek(this.songTimeSec);
    this.updateAnchorFret(this.songTimeSec);
  }

  private syncSchedulersToTime(timeSec: number): void {
    this.scheduledEventIdx = this.chart.events.findIndex((ev) => ev.timeSec >= timeSec - 0.01);
    if (this.scheduledEventIdx === -1) {
      this.scheduledEventIdx = this.chart.events.length;
    }
    const approxBeat = (timeSec * this.chart.bpm) / 60;
    this.lastScheduledMetronomeBeat = Math.floor(approxBeat) - 1;
  }

  private scheduleCountdownClick(beatNum: number): void {
    if (!this.synth) return;
    const vol = Math.max(0.25, this.mixer.metronomeVolume);
    this.synth.playMetronomeClick(beatNum === 4 || beatNum === 1, undefined, vol);
  }

  private startLoop(): void {
    this.stopLoop();
    this.lastPerfMs = performance.now();
    const tick = (nowMs: number) => {
      const dtRealSec = Math.min(0.08, Math.max(0, (nowMs - this.lastPerfMs) / 1000));
      this.lastPerfMs = nowMs;
      this.step(dtRealSec, nowMs);
      if (this.state === 'countdown' || this.state === 'playing' || this.state === 'waiting') {
        this.rafId = window.requestAnimationFrame(tick);
      }
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private step(dtRealSec: number, nowMs: number): void {
    const rep = this.repeater.getConfig();
    const speed = rep.speed;

    if (nowMs > this.detectedExpireMs) {
      this.detectedMidi = null;
      this.detectedNoteName = '--';
      this.pitchHint = '';
    }

    if (this.state === 'countdown') {
      const beatSec = 60 / Math.max(40, this.chart.bpm * speed);
      this.countdownRemainingSec -= dtRealSec;
      const newBeat = Math.max(1, Math.ceil(this.countdownRemainingSec / beatSec));
      if (this.countdownRemainingSec <= 0) {
        this.countdownBeat = 0;
        this.state = 'playing';
        this.backingPlayer.play(this.songTimeSec);
      } else if (newBeat !== this.countdownBeat) {
        this.countdownBeat = newBeat;
        this.scheduleCountdownClick(newBeat);
      }
      this.emitSnapshot();
      return;
    }

    if (this.state === 'playing') {
      this.songTimeSec += dtRealSec * speed;
      this.backingPlayer.syncPlaying(this.songTimeSec);
      this.scheduleLookaheadAudio(speed);

      const waitEv = this.hitDetector.advanceTime(this.songTimeSec, speed, rep.waitMode);
      if (rep.waitMode && waitEv) {
        this.waitingEvent = waitEv;
        this.songTimeSec = waitEv.timeSec;
        this.state = 'waiting';
        this.backingPlayer.pause();
      } else if (rep.enabled) {
        const bounds = this.repeater.getLoopBounds(this.chart);
        if (this.songTimeSec >= bounds.endTimeSec) {
          this.handleLoopEnd(bounds.startTimeSec, bounds.endTimeSec);
        }
      } else if (this.songTimeSec >= this.chart.durationSec + 0.4) {
        this.state = 'finished';
        this.backingPlayer.pause();
        this.stopLoop();
        const finalSnap = this.buildSnapshot();
        this.onSnapshot?.(finalSnap);
        this.onFinish?.(finalSnap);
        return;
      }
    } else if (this.state === 'waiting') {
      this.backingPlayer.pause();
    }

    this.updateAnchorFret(this.songTimeSec);
    this.emitSnapshot();
  }

  private handleLoopEnd(startTimeSec: number, endTimeSec: number): void {
    this.lastLoopPassIndex++;
    const stats = this.hitDetector.getStats();
    const res = this.repeater.evaluateLoopPass(stats.accuracy);
    if (res.leveledUp) {
      this.backingPlayer.setSpeed(res.newSpeed);
      this.onToast?.(`Riff Repeater acelerou para ${Math.round(res.newSpeed * 100)}%`);
    }
    this.songTimeSec = startTimeSec;
    this.hitDetector.resetRange(startTimeSec, endTimeSec);
    this.syncSchedulersToTime(startTimeSec);
    this.backingPlayer.seek(startTimeSec);
  }

  private scheduleLookaheadAudio(speed: number): void {
    if (!this.synth) return;
    const ctx = this.audioInput.getContext();
    const nowCtx = ctx.currentTime;
    const lookaheadSongSec = 0.09 * speed;
    const horizon = this.songTimeSec + lookaheadSongSec;

    // 1. Áudio guia sintetizado da tablatura
    while (this.scheduledEventIdx < this.chart.events.length) {
      const ev = this.chart.events[this.scheduledEventIdx];
      if (ev.timeSec > horizon) break;
      if (ev.timeSec >= this.songTimeSec - 0.04 && this.mixer.guideVolume > 0.01) {
        const deltaReal = Math.max(0, (ev.timeSec - this.songTimeSec) / speed);
        const when = nowCtx + deltaReal;
        if (ev.isChord) {
          this.synth.playChord(ev.notes, when, this.mixer.guideVolume * 0.55);
        } else if (ev.notes[0]) {
          const n = ev.notes[0];
          this.synth.playNote(
            n.midi,
            n.durationSec / speed,
            when,
            this.mixer.guideVolume * 0.55,
            n.technique
          );
        }
      }
      this.scheduledEventIdx++;
    }

    // 2. Metrônomo
    if (this.mixer.metronomeVolume > 0.01) {
      const currentBeatFloat = (this.songTimeSec * this.chart.bpm) / 60;
      const nextBeat = Math.floor(currentBeatFloat) + 1;
      if (nextBeat > this.lastScheduledMetronomeBeat) {
        const beatTimeSec = beatToSeconds(nextBeat, this.chart.tempoMap, this.chart.bpm);
        if (beatTimeSec <= horizon && beatTimeSec >= this.songTimeSec - 0.02) {
          const deltaReal = Math.max(0, (beatTimeSec - this.songTimeSec) / speed);
          const isAccent = nextBeat % 4 === 0;
          this.synth.playMetronomeClick(
            isAccent,
            nowCtx + deltaReal,
            this.mixer.metronomeVolume * 0.65
          );
          this.lastScheduledMetronomeBeat = nextBeat;
        }
      }
    }
  }

  private handleAudioFrame(frame: AudioFrame): void {
    const cal = this.audioInput.getCalibration();
    if (frame.gateOpen && frame.midi !== null) {
      const info = frame.freq ? freqToNoteInfo(frame.freq) : null;
      this.detectedMidi = frame.midi;
      this.detectedCents = frame.cents;
      this.detectedNoteName = info ? info.fullName : `M${frame.midi}`;
      this.detectedExpireMs = performance.now() + 320;
      this.updatePitchHint(frame.midi);
    }

    if (this.state !== 'playing' && this.state !== 'waiting') return;

    const rep = this.repeater.getConfig();
    const latencySec = frame.source === 'virtual' ? 0 : cal.latencyOffsetMs / 1000;
    const effectiveSongTime =
      this.state === 'waiting' ? this.songTimeSec : this.songTimeSec - latencySec;

    const hit = this.hitDetector.processFrame(
      frame,
      effectiveSongTime,
      cal.profile,
      rep.speed,
      rep.waitMode,
      this.waitingEvent
    );

    if (hit && this.state === 'waiting') {
      this.waitingEvent = null;
      this.state = 'playing';
      this.lastPerfMs = performance.now();
      this.backingPlayer.play(this.songTimeSec);
    }
  }

  private updatePitchHint(detectedMidi: number): void {
    const target = this.findVirtualTargetEvent();
    if (!target || target.isChord || target.notes.length === 0) {
      this.pitchHint = '';
      return;
    }
    const targetNote = target.notes[0];
    if (targetNote.fret < 0) {
      this.pitchHint = '';
      return;
    }
    const diff = targetNote.midi - detectedMidi;
    if (diff === 0) {
      this.pitchHint = 'Na mosca!';
    } else if (Math.abs(diff) <= 3) {
      this.pitchHint = diff > 0 ? `Suba +${diff} casa${diff > 1 ? 's' : ''}` : `Desça ${diff} casa${diff < -1 ? 's' : ''}`;
    } else {
      this.pitchHint = '';
    }
  }

  private findVirtualTargetEvent(): ChartEvent | null {
    if (this.waitingEvent) return this.waitingEvent;
    for (const ev of this.chart.events) {
      if (this.hitDetector.getEventStatus(ev.id) === 'pending' && ev.timeSec >= this.songTimeSec - 0.16) {
        return ev;
      }
    }
    return this.chart.events[0] ?? null;
  }

  private updateAnchorFret(timeSec: number): void {
    const upcoming = this.chart.events.filter(
      (ev) => ev.timeSec >= timeSec - 0.15 && ev.timeSec <= timeSec + 2.4
    );
    const fretted = upcoming
      .flatMap((ev) => ev.notes)
      .filter((n) => n.fret > 0)
      .map((n) => n.fret);

    if (fretted.length === 0) {
      this.activeAnchorFret = Math.max(0, this.activeAnchorFret);
      return;
    }
    const minFret = Math.min(...fretted);
    const maxFret = Math.max(...fretted);
    let target = Math.max(0, minFret - 1);
    if (maxFret - target > 4) {
      target = Math.max(0, Math.round((minFret + maxFret) / 2) - 2);
    }
    this.activeAnchorFret = Math.min(18, target);
  }

  buildSnapshot(): GameSnapshot {
    return {
      state: this.state,
      songTimeSec: this.songTimeSec,
      countdownBeat: this.countdownBeat,
      stats: this.hitDetector.getStats(),
      waitingEvent: this.waitingEvent,
      lastJudgement: this.hitDetector.getLastJudgement(),
      activeAnchorFret: this.activeAnchorFret,
      detectedMidi: this.detectedMidi,
      detectedCents: this.detectedCents,
      detectedNoteName: this.detectedNoteName,
      pitchHint: this.pitchHint,
    };
  }

  private emitSnapshot(): void {
    this.onSnapshot?.(this.buildSnapshot());
  }

  destroy(): void {
    this.stopLoop();
    this.unsubscribeAudio?.();
    this.backingPlayer.pause();
  }
}
