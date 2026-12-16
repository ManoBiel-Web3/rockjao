import { matchChord } from '../audio/pitchMath';
import { freqToMidiFloat } from '../core/musicTheory';
import type {
  AudioFrame,
  AudioProfile,
  ChartEvent,
  EventHitResult,
  HitJudgement,
  ScoreStats,
  TabChart,
} from '../core/types';

export type EventStatus = 'pending' | HitJudgement;

export interface ActiveSustain {
  eventId: string;
  endTimeSec: number;
  midis: number[];
  isChord: boolean;
  lastScoreTimeSec: number;
}

export class HitDetector {
  private events: ChartEvent[];
  private statuses = new Map<string, EventStatus>();
  private results = new Map<string, EventHitResult>();

  private score = 0;
  private streak = 0;
  private maxStreak = 0;
  private perfectCount = 0;
  private goodCount = 0;
  private missCount = 0;

  private lastHitMidi: number | null = null;
  private lastHitChordKey: string | null = null;
  private lastHitTimeSec = -999;
  private sawSilenceSinceLastHit = true;

  private activeSustain: ActiveSustain | null = null;
  private lastJudgement: EventHitResult | null = null;
  private recentFeedbacks: { result: EventHitResult; event: ChartEvent; createdAtMs: number }[] = [];

  constructor(chart: TabChart) {
    this.events = chart.events;
    this.resetAll();
  }

  resetAll(): void {
    this.statuses.clear();
    this.results.clear();
    for (const ev of this.events) {
      this.statuses.set(ev.id, 'pending');
    }
    this.score = 0;
    this.streak = 0;
    this.maxStreak = 0;
    this.perfectCount = 0;
    this.goodCount = 0;
    this.missCount = 0;
    this.lastHitMidi = null;
    this.lastHitChordKey = null;
    this.lastHitTimeSec = -999;
    this.sawSilenceSinceLastHit = true;
    this.activeSustain = null;
    this.lastJudgement = null;
    this.recentFeedbacks = [];
  }

  /**
   * Reabre apenas os eventos dentro do intervalo de loop ao reiniciar o Riff Repeater.
   */
  resetRange(startTimeSec: number, endTimeSec: number): void {
    for (const ev of this.events) {
      if (ev.timeSec >= startTimeSec - 0.01 && ev.timeSec <= endTimeSec + 0.01) {
        this.statuses.set(ev.id, 'pending');
        this.results.delete(ev.id);
      }
    }
    this.activeSustain = null;
    this.lastHitMidi = null;
    this.lastHitChordKey = null;
    this.sawSilenceSinceLastHit = true;
  }

  getEventStatus(eventId: string): EventStatus {
    return this.statuses.get(eventId) ?? 'pending';
  }

  getActiveSustain(): ActiveSustain | null {
    return this.activeSustain;
  }

  getLastJudgement(): EventHitResult | null {
    return this.lastJudgement;
  }

  getRecentFeedbacks(nowMs = Date.now()): { result: EventHitResult; event: ChartEvent; ageMs: number }[] {
    this.recentFeedbacks = this.recentFeedbacks.filter((f) => nowMs - f.createdAtMs < 950);
    return this.recentFeedbacks.map((f) => ({
      result: f.result,
      event: f.event,
      ageMs: nowMs - f.createdAtMs,
    }));
  }

  getStats(): ScoreStats {
    const totalEvaluated = this.perfectCount + this.goodCount + this.missCount;
    const weighted = this.perfectCount + this.goodCount * 0.72;
    const accuracy = totalEvaluated > 0 ? Math.round((weighted / totalEvaluated) * 100) : 100;
    const multiplier = 1 + Math.min(3, Math.floor(this.streak / 5));
    return {
      score: Math.round(this.score),
      streak: this.streak,
      maxStreak: this.maxStreak,
      multiplier,
      perfectCount: this.perfectCount,
      goodCount: this.goodCount,
      missCount: this.missCount,
      totalEvaluated,
      accuracy,
    };
  }

  private getWindows(speed: number): { perfect: number; good: number; missAfter: number } {
    const scale = 1 / Math.max(0.55, Math.min(1.0, speed));
    return {
      perfect: 0.065 * scale,
      good: 0.135 * scale,
      missAfter: 0.195 * scale,
    };
  }

  /**
   * Avança o tempo de música: no Wait Mode retorna o próximo evento que bloqueia a pista;
   * no modo normal marca como 'miss' eventos que passaram da janela sem acerto.
   */
  advanceTime(songTimeSec: number, speed: number, waitMode: boolean): ChartEvent | null {
    const win = this.getWindows(speed);

    if (this.activeSustain && songTimeSec > this.activeSustain.endTimeSec) {
      this.activeSustain = null;
    }

    if (waitMode) {
      for (const ev of this.events) {
        if (this.statuses.get(ev.id) === 'pending' && ev.timeSec <= songTimeSec + 0.015) {
          return ev;
        }
      }
      return null;
    }

    for (const ev of this.events) {
      if (this.statuses.get(ev.id) !== 'pending') continue;
      if (songTimeSec - ev.timeSec > win.missAfter) {
        this.recordMiss(ev, songTimeSec);
      }
    }
    return null;
  }

  private recordMiss(ev: ChartEvent, songTimeSec: number): void {
    this.statuses.set(ev.id, 'miss');
    this.streak = 0;
    this.missCount++;
    const result: EventHitResult = {
      eventId: ev.id,
      judgement: 'miss',
      deltaMs: Math.round((songTimeSec - ev.timeSec) * 1000),
      scoreEarned: 0,
      timeSec: songTimeSec,
    };
    this.results.set(ev.id, result);
    this.lastJudgement = result;
    this.recentFeedbacks.push({ result, event: ev, createdAtMs: Date.now() });
  }

  private recordHit(ev: ChartEvent, judgement: 'perfect' | 'good', deltaSec: number, songTimeSec: number): EventHitResult {
    this.statuses.set(ev.id, judgement);
    this.streak++;
    if (this.streak > this.maxStreak) this.maxStreak = this.streak;
    if (judgement === 'perfect') this.perfectCount++;
    else this.goodCount++;

    const multiplier = 1 + Math.min(3, Math.floor(this.streak / 5));
    const basePoints = judgement === 'perfect' ? 100 : 60;
    const scoreEarned = basePoints * multiplier;
    this.score += scoreEarned;

    const validNotes = ev.notes.filter((n) => n.fret >= 0);
    if (validNotes.length === 1) {
      this.lastHitMidi = validNotes[0].midi;
      this.lastHitChordKey = null;
    } else if (validNotes.length >= 2) {
      this.lastHitChordKey = validNotes
        .map((n) => n.midi)
        .sort((a, b) => a - b)
        .join(',');
      this.lastHitMidi = null;
    }

    this.lastHitTimeSec = songTimeSec;
    this.sawSilenceSinceLastHit = false;

    if (ev.durationSec >= 0.45 && validNotes.length > 0) {
      this.activeSustain = {
        eventId: ev.id,
        endTimeSec: ev.timeSec + ev.durationSec * 0.88,
        midis: validNotes.map((n) => n.midi),
        isChord: ev.isChord,
        lastScoreTimeSec: songTimeSec,
      };
    }

    const result: EventHitResult = {
      eventId: ev.id,
      judgement,
      deltaMs: Math.round(deltaSec * 1000),
      scoreEarned,
      timeSec: songTimeSec,
    };
    this.results.set(ev.id, result);
    this.lastJudgement = result;
    this.recentFeedbacks.push({ result, event: ev, createdAtMs: Date.now() });
    return result;
  }

  private matchesEvent(
    ev: ChartEvent,
    frame: AudioFrame,
    profile: AudioProfile
  ): boolean {
    const validNotes = ev.notes.filter((n) => n.fret >= 0);

    // Dead note / batida abafada
    if (validNotes.length === 0 || ev.notes.every((n) => n.technique === 'dead')) {
      return frame.source === 'virtual' || (frame.gateOpen && frame.isOnset);
    }

    // Modo simulador virtual pelo teclado
    if (frame.source === 'virtual') {
      if (frame.virtualMidis && frame.virtualMidis.length > 0) {
        if (ev.isChord) {
          const hits = validNotes.filter((n) => frame.virtualMidis!.includes(n.midi)).length;
          return hits >= Math.min(2, validNotes.length);
        }
        return frame.virtualMidis.includes(validNotes[0].midi);
      }
      if (frame.midi !== null) {
        return validNotes.some((n) => n.midi === frame.midi);
      }
      return false;
    }

    if (!frame.gateOpen) return false;

    // Acordes (polifônico)
    if (ev.isChord && validNotes.length >= 2) {
      const expectedMidis = validNotes.map((n) => n.midi);
      const chordKey = [...expectedMidis].sort((a, b) => a - b).join(',');

      // Evita que o mesmo acorde sustentado pontue outro idêntico logo em seguida sem palhetada
      if (
        this.lastHitChordKey === chordKey &&
        !frame.isOnset &&
        !this.sawSilenceSinceLastHit
      ) {
        return false;
      }

      if (frame.noteEnergies && frame.chroma) {
        const res = matchChord(
          expectedMidis,
          frame.noteEnergies,
          frame.chroma,
          frame.noiseFloorLinear ?? 0.001,
          profile
        );
        return res.matched;
      }
      return false;
    }

    // Nota simples (monofônico YIN)
    const target = validNotes[0];
    if (!frame.freq || frame.clarity < 0.72) return false;

    const detectedMidiFloat = freqToMidiFloat(frame.freq);
    const isLegato =
      target.technique === 'hammer' ||
      target.technique === 'pull' ||
      target.technique === 'slideUp' ||
      target.technique === 'slideDown';

    // Guarda contra nota repetida na mesma casa sem novo ataque
    if (
      this.lastHitMidi === target.midi &&
      !isLegato &&
      !frame.isOnset &&
      !this.sawSilenceSinceLastHit
    ) {
      return false;
    }

    if (target.technique === 'bend') {
      const targetBend = target.midi + (target.bendSemitones ?? 2);
      return detectedMidiFloat >= target.midi - 0.35 && detectedMidiFloat <= targetBend + 0.65;
    }

    return Math.abs(detectedMidiFloat - target.midi) <= 0.45;
  }

  /**
   * Processa um frame de áudio contra os eventos pendentes da janela atual.
   */
  processFrame(
    frame: AudioFrame,
    songTimeSec: number,
    profile: AudioProfile,
    speed: number,
    waitMode: boolean,
    waitingEvent: ChartEvent | null
  ): EventHitResult | null {
    if (!frame.gateOpen && frame.source !== 'virtual') {
      this.sawSilenceSinceLastHit = true;
      return null;
    }

    // Pontuação contínua de sustain
    if (this.activeSustain && frame.gateOpen) {
      if (songTimeSec <= this.activeSustain.endTimeSec) {
        const dt = songTimeSec - this.activeSustain.lastScoreTimeSec;
        if (dt >= 0.08) {
          const sustains =
            frame.source === 'virtual' ||
            (frame.freq !== null &&
              this.activeSustain.midis.some((m) => Math.abs(freqToMidiFloat(frame.freq!) - m) <= 0.6)) ||
            this.activeSustain.isChord;
          if (sustains) {
            this.score += 12;
            this.activeSustain.lastScoreTimeSec = songTimeSec;
          }
        }
      } else {
        this.activeSustain = null;
      }
    }

    const win = this.getWindows(speed);

    if (waitMode) {
      if (!waitingEvent) return null;
      if (this.statuses.get(waitingEvent.id) !== 'pending') return null;
      // Em Wait Mode, evita dupla ativação acidental no mesmo instante (<80ms) de uma nota igual anterior
      if (
        frame.timestamp - this.lastHitTimeSec < 0.08 &&
        !frame.isOnset &&
        !this.sawSilenceSinceLastHit
      ) {
        return null;
      }
      if (this.matchesEvent(waitingEvent, frame, profile)) {
        return this.recordHit(waitingEvent, 'perfect', 0, songTimeSec);
      }
      return null;
    }

    // Modo normal: procura primeiro evento pendente dentro da janela [time - good, time + missAfter]
    for (const ev of this.events) {
      if (this.statuses.get(ev.id) !== 'pending') continue;
      const delta = songTimeSec - ev.timeSec;
      if (delta < -win.good) break; // Eventos estão ordenados cronologicamente
      if (delta > win.missAfter) continue;

      if (this.matchesEvent(ev, frame, profile)) {
        const judgement: 'perfect' | 'good' = Math.abs(delta) <= win.perfect ? 'perfect' : 'good';
        return this.recordHit(ev, judgement, delta, songTimeSec);
      }
    }

    return null;
  }
}
