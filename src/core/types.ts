export type NoteTechnique =
  | 'normal'
  | 'hammer'
  | 'pull'
  | 'slideUp'
  | 'slideDown'
  | 'bend'
  | 'palmMute'
  | 'dead'
  | 'vibrato'
  | 'harmonic';

export interface TabNote {
  /** 1 = corda mais aguda (e), 6 = corda mais grave (E) */
  string: number;
  /** Casa 0..24, ou -1 para dead note sem altura definida */
  fret: number;
  /** Nota MIDI real (afinação da corda + casa + capo) */
  midi: number;
  durationSec: number;
  technique?: NoteTechnique;
  bendSemitones?: number;
  slideTargetFret?: number;
  tieFromPrevious?: boolean;
}

export interface ChartEvent {
  id: string;
  timeSec: number;
  beat: number;
  measureIndex: number;
  durationSec: number;
  isChord: boolean;
  chordName?: string;
  notes: TabNote[];
}

export interface MeasureMeta {
  index: number;
  startTimeSec: number;
  endTimeSec: number;
  startBeat: number;
  endBeat: number;
  label?: string;
}

export interface TempoPoint {
  beat: number;
  bpm: number;
}

export interface TimeSignaturePoint {
  measure: number;
  numerator: number;
  denominator: number;
}

export type ChartSourceFormat =
  | 'ascii'
  | 'guitarpro'
  | 'musicxml'
  | 'midi'
  | 'editor'
  | 'builtin';

export interface TabChart {
  id: string;
  title: string;
  artist: string;
  sourceFormat: ChartSourceFormat;
  /** Índice 0 = corda 1 (e aguda = 64), índice 5 = corda 6 (E grave = 40) */
  tuning: number[];
  tuningName: string;
  capo: number;
  bpm: number;
  tempoMap: TempoPoint[];
  timeSignatures: TimeSignaturePoint[];
  measures: MeasureMeta[];
  events: ChartEvent[];
  durationSec: number;
}

export type AudioProfile = 'mic-clean' | 'mic-distorted' | 'interface-direct';

export interface AudioCalibration {
  deviceId: string;
  gain: number;
  noiseGate: number;
  profile: AudioProfile;
  latencyOffsetMs: number;
}

export interface AudioFrame {
  timestamp: number;
  rms: number;
  gateOpen: boolean;
  freq: number | null;
  midi: number | null;
  cents: number;
  clarity: number;
  isOnset: boolean;
  noteEnergies?: Float32Array;
  chroma?: Float32Array;
  noiseFloorLinear?: number;
  source: 'mic' | 'virtual';
  /** Opcional para acordes virtuais disparados pelo simulador */
  virtualMidis?: number[];
}

export type HitJudgement = 'perfect' | 'good' | 'miss';

export interface RiffRepeaterConfig {
  enabled: boolean;
  startMeasure: number;
  endMeasure: number;
  speed: number;
  waitMode: boolean;
  autoLevelUp: boolean;
}

export interface EventHitResult {
  eventId: string;
  judgement: HitJudgement;
  deltaMs: number;
  scoreEarned: number;
  timeSec: number;
}

export interface ScoreStats {
  score: number;
  streak: number;
  maxStreak: number;
  multiplier: number;
  perfectCount: number;
  goodCount: number;
  missCount: number;
  totalEvaluated: number;
  accuracy: number;
}

export type GameState = 'idle' | 'countdown' | 'playing' | 'paused' | 'waiting' | 'finished';

export interface GameSnapshot {
  state: GameState;
  songTimeSec: number;
  countdownBeat: number;
  stats: ScoreStats;
  waitingEvent: ChartEvent | null;
  lastJudgement: EventHitResult | null;
  activeAnchorFret: number;
  detectedMidi: number | null;
  detectedCents: number;
  detectedNoteName: string;
  pitchHint: string;
}

export type AppViewId = 'play' | 'library' | 'editor' | 'tuner' | 'calibration';
