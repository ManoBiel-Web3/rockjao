import { Midi } from '@tonejs/midi';
import {
  beatToSeconds,
  findTuningPresetName,
  TUNING_PRESETS,
} from '../core/musicTheory';
import type { MeasureMeta, TabChart, TempoPoint, TimeSignaturePoint } from '../core/types';
import { optimizeFretboardPositions, type RawMidiGroup } from './fretboardOptimizer';

export interface MidiTrackSummary {
  index: number;
  name: string;
  instrument: string;
  channel: number;
  isPercussion: boolean;
  noteCount: number;
}

export interface MidiFileSummary {
  title: string;
  bpm: number;
  tracks: MidiTrackSummary[];
}

export function inspectMidiFile(buffer: ArrayBuffer): MidiFileSummary {
  const midi = new Midi(buffer);
  const initialBpm = midi.header.tempos[0]?.bpm ?? 120;
  const tracks: MidiTrackSummary[] = midi.tracks.map((track, idx) => ({
    index: idx,
    name: track.name?.trim() || `Faixa ${idx + 1}`,
    instrument: track.instrument?.name || 'Guitarra',
    channel: track.channel,
    isPercussion: track.channel === 9 || Boolean(track.instrument?.percussion),
    noteCount: track.notes.length,
  }));

  return {
    title: midi.name?.trim() || 'Arquivo MIDI',
    bpm: Math.round(initialBpm),
    tracks,
  };
}

export function importMidiTrack(
  buffer: ArrayBuffer,
  trackIndex: number,
  tuning: number[] = [...TUNING_PRESETS[0].tuning],
  tuningName?: string
): TabChart {
  const midi = new Midi(buffer);
  const track = midi.tracks[trackIndex] ?? midi.tracks.find((t) => t.notes.length > 0);
  if (!track || track.notes.length === 0) {
    throw new Error('A faixa MIDI selecionada não possui notas.');
  }

  const ppq = midi.header.ppq || 480;
  const initialBpm = Math.round(midi.header.tempos[0]?.bpm ?? 120);
  const tempoMap: TempoPoint[] =
    midi.header.tempos.length > 0
      ? midi.header.tempos.map((t) => ({ beat: t.ticks / ppq, bpm: t.bpm }))
      : [{ beat: 0, bpm: initialBpm }];

  const sig = midi.header.timeSignatures[0]?.timeSignature ?? [4, 4];
  const numerator = sig[0] || 4;
  const denominator = sig[1] || 4;
  const beatsPerMeasure = (numerator * 4) / denominator;

  // Agrupa notas que acontecem em até 30ms como acorde simultâneo
  const sortedNotes = [...track.notes].sort((a, b) => a.ticks - b.ticks);
  const rawGroups: RawMidiGroup[] = [];

  for (const n of sortedNotes) {
    const beat = n.ticks / ppq;
    const timeSec = n.time;
    const durationSec = Math.max(0.14, n.duration);
    const measureIndex = Math.floor(beat / beatsPerMeasure);

    const last = rawGroups[rawGroups.length - 1];
    if (last && Math.abs(last.timeSec - timeSec) <= 0.03) {
      if (!last.midis.includes(n.midi)) {
        last.midis.push(n.midi);
      }
      last.durationSec = Math.max(last.durationSec, durationSec);
    } else {
      rawGroups.push({
        timeSec,
        beat,
        measureIndex,
        durationSec,
        midis: [n.midi],
      });
    }
  }

  const maxMeasure = rawGroups.reduce((m, g) => Math.max(m, g.measureIndex), 0);
  const measures: MeasureMeta[] = [];
  for (let m = 0; m <= maxMeasure; m++) {
    const startBeat = m * beatsPerMeasure;
    const endBeat = startBeat + beatsPerMeasure;
    measures.push({
      index: m,
      startBeat,
      endBeat,
      startTimeSec: beatToSeconds(startBeat, tempoMap, initialBpm),
      endTimeSec: beatToSeconds(endBeat, tempoMap, initialBpm),
    });
  }

  const events = optimizeFretboardPositions(rawGroups, tuning, 0);
  const timeSignatures: TimeSignaturePoint[] = [{ measure: 0, numerator, denominator }];
  const lastMeasureEnd = measures[measures.length - 1]?.endTimeSec ?? 2;
  const lastEventEnd = events.reduce((max, ev) => Math.max(max, ev.timeSec + ev.durationSec), 0);

  return {
    id: `midi-${Date.now()}`,
    title: midi.name?.trim() || track.name?.trim() || 'Música MIDI',
    artist: track.instrument?.name || 'MIDI Import',
    sourceFormat: 'midi',
    tuning: [...tuning],
    tuningName: tuningName ?? findTuningPresetName(tuning),
    capo: 0,
    bpm: initialBpm,
    tempoMap,
    timeSignatures,
    measures,
    events,
    durationSec: Math.max(lastMeasureEnd, lastEventEnd, 1),
  };
}
