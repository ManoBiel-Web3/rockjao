import type { ChartEvent, MeasureMeta, TabChart, TempoPoint, TimeSignaturePoint } from './types';

export const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'] as const;

/** Índice 0 = corda 1 (e aguda), índice 5 = corda 6 (E grave) */
export const STRING_COLORS = [
  '#EC4899', // 1 - e (Rosa vivo)
  '#22C55E', // 2 - B (Esmeralda)
  '#F97316', // 3 - G (Laranja)
  '#0EA5E9', // 4 - D (Azul celeste)
  '#EAB308', // 5 - A (Ouro)
  '#EF4444', // 6 - E (Vermelho)
] as const;

export const STRING_SHORT_LABELS = ['e', 'B', 'G', 'D', 'A', 'E'] as const;

export interface TuningPreset {
  id: string;
  name: string;
  tuning: number[];
}

export const TUNING_PRESETS: TuningPreset[] = [
  { id: 'e-standard', name: 'E Standard', tuning: [64, 59, 55, 50, 45, 40] },
  { id: 'drop-d', name: 'Drop D', tuning: [64, 59, 55, 50, 45, 38] },
  { id: 'eb-standard', name: 'Eb Standard (1/2 tom abaixo)', tuning: [63, 58, 54, 49, 44, 39] },
  { id: 'd-standard', name: 'D Standard (1 tom abaixo)', tuning: [62, 57, 53, 48, 43, 38] },
  { id: 'drop-c', name: 'Drop C', tuning: [62, 57, 53, 48, 43, 36] },
  { id: 'open-g', name: 'Open G (DGDGBD)', tuning: [62, 59, 55, 50, 43, 38] },
  { id: 'dadgad', name: 'DADGAD', tuning: [62, 57, 55, 50, 45, 38] },
];

export interface NoteInfo {
  name: string;
  octave: number;
  midi: number;
  cents: number;
  fullName: string;
}

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function freqToMidiFloat(freq: number): number {
  return 69 + 12 * Math.log2(freq / 440);
}

export function freqToMidi(freq: number): number {
  return Math.round(freqToMidiFloat(freq));
}

export function midiToNoteName(midi: number, withOctave = true): string {
  const rounded = Math.round(midi);
  const pc = ((rounded % 12) + 12) % 12;
  const octave = Math.floor(rounded / 12) - 1;
  return withOctave ? `${NOTE_NAMES[pc]}${octave}` : NOTE_NAMES[pc];
}

export function freqToNoteInfo(freq: number): NoteInfo {
  const midiFloat = freqToMidiFloat(freq);
  const midi = Math.round(midiFloat);
  const cents = (midiFloat - midi) * 100;
  const pc = ((midi % 12) + 12) % 12;
  const octave = Math.floor(midi / 12) - 1;
  const name = NOTE_NAMES[pc];
  return {
    name,
    octave,
    midi,
    cents,
    fullName: `${name}${octave}`,
  };
}

export function stringFretToMidi(
  stringNum: number,
  fret: number,
  tuning: number[],
  capo = 0
): number {
  const idx = Math.max(0, Math.min(tuning.length - 1, stringNum - 1));
  if (fret < 0) return tuning[idx] + capo;
  return tuning[idx] + fret + capo;
}

export function findTuningPresetName(tuning: number[]): string {
  for (const preset of TUNING_PRESETS) {
    if (
      preset.tuning.length === tuning.length &&
      preset.tuning.every((m, i) => m === tuning[i])
    ) {
      return preset.name;
    }
  }
  return tuning
    .slice()
    .reverse()
    .map((m) => midiToNoteName(m, false))
    .join(' ');
}

const CHORD_PATTERNS: { suffix: string; intervals: number[] }[] = [
  { suffix: '5', intervals: [0, 7] },
  { suffix: '', intervals: [0, 4, 7] },
  { suffix: 'm', intervals: [0, 3, 7] },
  { suffix: '7', intervals: [0, 4, 7, 10] },
  { suffix: 'maj7', intervals: [0, 4, 7, 11] },
  { suffix: 'm7', intervals: [0, 3, 7, 10] },
  { suffix: 'sus2', intervals: [0, 2, 7] },
  { suffix: 'sus4', intervals: [0, 5, 7] },
  { suffix: 'add9', intervals: [0, 2, 4, 7] },
  { suffix: 'dim', intervals: [0, 3, 6] },
];

export function identifyChordName(midis: number[]): string | undefined {
  const valid = midis.filter((m) => Number.isFinite(m) && m > 0);
  if (valid.length < 2) return undefined;

  const sorted = [...valid].sort((a, b) => a - b);
  const uniquePcs = Array.from(new Set(sorted.map((m) => ((m % 12) + 12) % 12)));
  if (uniquePcs.length < 2) return undefined;

  const bassPc = ((sorted[0] % 12) + 12) % 12;

  // Testa primeiro considerando a nota mais grave como tônica
  const candidates = [bassPc, ...uniquePcs.filter((pc) => pc !== bassPc)];

  for (const root of candidates) {
    const intervals = uniquePcs
      .map((pc) => (pc - root + 12) % 12)
      .sort((a, b) => a - b);

    for (const pat of CHORD_PATTERNS) {
      if (
        intervals.length === pat.intervals.length &&
        intervals.every((val, i) => val === pat.intervals[i])
      ) {
        const rootName = NOTE_NAMES[root];
        if (root !== bassPc) {
          return `${rootName}${pat.suffix}/${NOTE_NAMES[bassPc]}`;
        }
        return `${rootName}${pat.suffix}`;
      }
    }

    // Power chord com ou sem terça omitida em vozes de 4 notas (ex: 7th sem 5th)
    if (root === bassPc && intervals.includes(4) && intervals.includes(10) && !intervals.includes(7)) {
      return `${NOTE_NAMES[root]}7`;
    }
  }

  return `${NOTE_NAMES[bassPc]}*`;
}

/**
 * Converte uma posição em batidas (quarter notes) para segundos respeitando o tempoMap.
 */
export function beatToSeconds(beat: number, tempoMap: TempoPoint[], fallbackBpm = 120): number {
  const sorted =
    tempoMap.length > 0
      ? [...tempoMap].sort((a, b) => a.beat - b.beat)
      : [{ beat: 0, bpm: fallbackBpm }];

  if (beat <= 0) return 0;

  let accSec = 0;
  let prevBeat = 0;
  let currentBpm = sorted[0]?.bpm > 0 ? sorted[0].bpm : fallbackBpm;

  for (let i = 0; i < sorted.length; i++) {
    const point = sorted[i];
    if (point.beat <= 0) {
      currentBpm = point.bpm > 0 ? point.bpm : currentBpm;
      continue;
    }
    if (beat <= point.beat) {
      accSec += ((beat - prevBeat) * 60) / currentBpm;
      return accSec;
    }
    accSec += ((point.beat - prevBeat) * 60) / currentBpm;
    prevBeat = point.beat;
    currentBpm = point.bpm > 0 ? point.bpm : currentBpm;
  }

  accSec += ((beat - prevBeat) * 60) / currentBpm;
  return accSec;
}

export function getTimeSignatureAtMeasure(
  measureIndex: number,
  timeSignatures: TimeSignaturePoint[]
): { numerator: number; denominator: number } {
  let current = { numerator: 4, denominator: 4 };
  for (const ts of timeSignatures) {
    if (ts.measure <= measureIndex) {
      current = { numerator: ts.numerator, denominator: ts.denominator };
    }
  }
  return current;
}

/**
 * Recalcula startTimeSec/endTimeSec de compassos e eventos após alterar BPM ou editar notas.
 */
export function rebuildChartTimings(chart: TabChart): TabChart {
  const tempoMap: TempoPoint[] =
    chart.tempoMap.length > 0 ? chart.tempoMap : [{ beat: 0, bpm: chart.bpm }];

  const measureCount = Math.max(
    chart.measures.length,
    chart.events.reduce((max, ev) => Math.max(max, ev.measureIndex + 1), 1)
  );

  const measures: MeasureMeta[] = [];
  let cursorBeat = 0;
  for (let m = 0; m < measureCount; m++) {
    const ts = getTimeSignatureAtMeasure(m, chart.timeSignatures);
    const beatsInMeasure = (ts.numerator * 4) / ts.denominator;
    const startBeat = cursorBeat;
    const endBeat = cursorBeat + beatsInMeasure;
    measures.push({
      index: m,
      startBeat,
      endBeat,
      startTimeSec: beatToSeconds(startBeat, tempoMap, chart.bpm),
      endTimeSec: beatToSeconds(endBeat, tempoMap, chart.bpm),
      label: chart.measures[m]?.label,
    });
    cursorBeat = endBeat;
  }

  const events: ChartEvent[] = chart.events
    .map((ev) => {
      const timeSec = beatToSeconds(ev.beat, tempoMap, chart.bpm);
      return {
        ...ev,
        timeSec,
        notes: ev.notes.map((n) => ({
          ...n,
          midi:
            n.fret >= 0
              ? stringFretToMidi(n.string, n.fret, chart.tuning, chart.capo)
              : n.midi,
        })),
      };
    })
    .sort((a, b) => a.timeSec - b.timeSec);

  const lastMeasureEnd = measures.length > 0 ? measures[measures.length - 1].endTimeSec : 0;
  const lastEventEnd = events.reduce(
    (max, ev) => Math.max(max, ev.timeSec + ev.durationSec),
    0
  );

  return {
    ...chart,
    tempoMap,
    measures,
    events,
    durationSec: Math.max(lastMeasureEnd, lastEventEnd, 1),
  };
}
