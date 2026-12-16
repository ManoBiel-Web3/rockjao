import * as alphaTab from '@coderline/alphatab/core';
import {
  beatToSeconds,
  findTuningPresetName,
  identifyChordName,
  stringFretToMidi,
} from '../core/musicTheory';
import type {
  ChartEvent,
  ChartSourceFormat,
  MeasureMeta,
  NoteTechnique,
  TabChart,
  TabNote,
  TempoPoint,
  TimeSignaturePoint,
} from '../core/types';

export interface AlphaTabTrackInfo {
  index: number;
  name: string;
  isPercussion: boolean;
  stringCount: number;
  tuningName: string;
  noteCount: number;
}

export interface AlphaTabFileSummary {
  title: string;
  artist: string;
  tracks: AlphaTabTrackInfo[];
}

const TICKS_PER_QUARTER = 960;

function loadAlphaTabScore(bytes: Uint8Array): alphaTab.model.Score {
  const settings = new alphaTab.Settings();
  return alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, settings);
}

function extractTempoAndMeasures(score: alphaTab.model.Score): {
  initialBpm: number;
  tempoMap: TempoPoint[];
  timeSignatures: TimeSignaturePoint[];
  measures: MeasureMeta[];
} {
  const tempoMap: TempoPoint[] = [];
  const timeSignatures: TimeSignaturePoint[] = [];

  let prevSigNum = -1;
  let prevSigDen = -1;

  for (let m = 0; m < score.masterBars.length; m++) {
    const mb = score.masterBars[m];
    const barStartBeat = mb.start / TICKS_PER_QUARTER;

    if (mb.timeSignatureNumerator !== prevSigNum || mb.timeSignatureDenominator !== prevSigDen) {
      timeSignatures.push({
        measure: m,
        numerator: mb.timeSignatureNumerator || 4,
        denominator: mb.timeSignatureDenominator || 4,
      });
      prevSigNum = mb.timeSignatureNumerator;
      prevSigDen = mb.timeSignatureDenominator;
    }

    const barDurationBeats = ((mb.timeSignatureNumerator || 4) * 4) / (mb.timeSignatureDenominator || 4);

    if (mb.tempoAutomations && mb.tempoAutomations.length > 0) {
      for (const auto of mb.tempoAutomations) {
        if (auto.value > 0) {
          tempoMap.push({
            beat: barStartBeat + (auto.ratioPosition || 0) * barDurationBeats,
            bpm: auto.value,
          });
        }
      }
    }
  }

  const initialBpm = tempoMap[0]?.bpm ?? 120;
  if (tempoMap.length === 0) {
    tempoMap.push({ beat: 0, bpm: initialBpm });
  }

  const measures: MeasureMeta[] = score.masterBars.map((mb, idx) => {
    const startBeat = mb.start / TICKS_PER_QUARTER;
    const beatsInBar = ((mb.timeSignatureNumerator || 4) * 4) / (mb.timeSignatureDenominator || 4);
    const endBeat = startBeat + beatsInBar;
    return {
      index: idx,
      startBeat,
      endBeat,
      startTimeSec: beatToSeconds(startBeat, tempoMap, initialBpm),
      endTimeSec: beatToSeconds(endBeat, tempoMap, initialBpm),
      label: mb.section?.text || undefined,
    };
  });

  return { initialBpm, tempoMap, timeSignatures, measures };
}

function mapAlphaTabTechnique(note: alphaTab.model.Note, beat: alphaTab.model.Beat): {
  technique: NoteTechnique;
  bendSemitones?: number;
} {
  if (note.isDead) return { technique: 'dead' };
  if (note.bendPoints && note.bendPoints.length > 0) {
    const maxVal = note.bendPoints.reduce((max, pt) => Math.max(max, pt.value), 0);
    // No alphaTab, 1 semitom = 2 pontos (4 = tom inteiro)
    const bendSemitones = Math.max(1, Math.round(maxVal / 2));
    return { technique: 'bend', bendSemitones };
  }
  if (note.hammerPullOrigin) {
    const originFret = note.hammerPullOrigin.fret;
    return { technique: note.fret >= originFret ? 'hammer' : 'pull' };
  }
  if (note.slideInType === alphaTab.model.SlideInType.IntoFromBelow) {
    return { technique: 'slideUp' };
  }
  if (note.slideInType === alphaTab.model.SlideInType.IntoFromAbove) {
    return { technique: 'slideDown' };
  }
  if (
    note.slideOutType === alphaTab.model.SlideOutType.Shift ||
    note.slideOutType === alphaTab.model.SlideOutType.Legato ||
    note.slideOutType === alphaTab.model.SlideOutType.OutUp
  ) {
    return { technique: 'slideUp' };
  }
  if (note.slideOutType === alphaTab.model.SlideOutType.OutDown) {
    return { technique: 'slideDown' };
  }
  if (note.isPalmMute || beat.isPalmMute) return { technique: 'palmMute' };
  if (note.harmonicType !== alphaTab.model.HarmonicType.None) return { technique: 'harmonic' };
  if (
    note.vibrato !== alphaTab.model.VibratoType.None ||
    beat.vibrato !== alphaTab.model.VibratoType.None
  ) {
    return { technique: 'vibrato' };
  }
  return { technique: 'normal' };
}

export function inspectAlphaTabFile(bytes: Uint8Array): AlphaTabFileSummary {
  const score = loadAlphaTabScore(bytes);
  const tracks: AlphaTabTrackInfo[] = score.tracks.map((track, idx) => {
    const staff = track.staves[0];
    const tunings = staff?.stringTuning?.tunings ?? [64, 59, 55, 50, 45, 40];
    let noteCount = 0;
    if (staff) {
      for (const bar of staff.bars) {
        for (const voice of bar.voices) {
          for (const beat of voice.beats) {
            noteCount += beat.notes.filter((n) => !n.isTieDestination).length;
          }
        }
      }
    }

    return {
      index: idx,
      name: track.name || `Faixa ${idx + 1}`,
      isPercussion: Boolean(staff?.isPercussion),
      stringCount: tunings.length,
      tuningName: tunings.length === 6 ? findTuningPresetName(tunings) : `${tunings.length} cordas`,
      noteCount,
    };
  });

  return {
    title: score.title?.trim() || 'Música Guitar Pro',
    artist: score.artist?.trim() || 'Artista Desconhecido',
    tracks,
  };
}

export function importAlphaTabTrack(
  bytes: Uint8Array,
  trackIndex: number,
  sourceFormat: ChartSourceFormat = 'guitarpro'
): TabChart {
  const score = loadAlphaTabScore(bytes);
  const track = score.tracks[trackIndex] ?? score.tracks[0];
  if (!track) {
    throw new Error('Nenhuma faixa encontrada no arquivo.');
  }

  const staff = track.staves[0];
  if (!staff) {
    throw new Error('A faixa selecionada não possui pauta/tablatura.');
  }

  const rawTuning =
    staff.stringTuning?.tunings && staff.stringTuning.tunings.length > 0
      ? [...staff.stringTuning.tunings]
      : [64, 59, 55, 50, 45, 40];

  // Normaliza para 6 cordas no formato RockJão (índice 0 = corda 1 aguda .. índice 5 = corda 6 grave)
  const stringCount = rawTuning.length;
  const tuning =
    stringCount === 6
      ? rawTuning
      : [64, 59, 55, 50, 45, 40].map((def, i) => rawTuning[i] ?? def);
  const capo = staff.capo || 0;

  const { initialBpm, tempoMap, timeSignatures, measures } = extractTempoAndMeasures(score);
  const events: ChartEvent[] = [];

  // Mapa para estender a duração de notas ligadas (tieDestination)
  const lastNoteByString = new Map<number, TabNote>();
  const lastEventByString = new Map<number, ChartEvent>();

  for (let barIdx = 0; barIdx < staff.bars.length; barIdx++) {
    const bar = staff.bars[barIdx];
    const barStartTicks = score.masterBars[barIdx]?.start ?? 0;

    for (const voice of bar.voices) {
      if (voice.isEmpty) continue;
      for (const beat of voice.beats) {
        if (beat.isEmpty || beat.notes.length === 0) continue;

        const absTicks =
          typeof beat.absolutePlaybackStart === 'number' && beat.absolutePlaybackStart >= 0
            ? beat.absolutePlaybackStart
            : barStartTicks + (beat.playbackStart || 0);
        const beatPos = absTicks / TICKS_PER_QUARTER;
        const timeSec = beatToSeconds(beatPos, tempoMap, initialBpm);
        const endBeatPos = beatPos + (beat.playbackDuration || 960) / TICKS_PER_QUARTER;
        const durSec = Math.max(
          0.12,
          beatToSeconds(endBeatPos, tempoMap, initialBpm) - timeSec
        );

        const notes: TabNote[] = [];

        for (const n of beat.notes) {
          // IMPORTANTE: No AlphaTab, note.string=1 é a corda mais GRAVE (6 no padrão Guitarra)
          // e note.string=stringCount é a mais AGUDA (1 no padrão Guitarra).
          const ourString = Math.max(1, Math.min(6, stringCount - n.string + 1));

          if (n.isTieDestination) {
            const prevNote = lastNoteByString.get(ourString);
            const prevEvent = lastEventByString.get(ourString);
            if (prevNote) prevNote.durationSec += durSec;
            if (prevEvent) prevEvent.durationSec = Math.max(prevEvent.durationSec, prevNote?.durationSec ?? durSec);
            continue;
          }

          const fret = n.isDead ? -1 : Math.max(0, Math.min(24, n.fret));
          const { technique, bendSemitones } = mapAlphaTabTechnique(n, beat);
          const midi =
            fret >= 0 ? stringFretToMidi(ourString, fret, tuning, capo) : tuning[ourString - 1];

          const tabNote: TabNote = {
            string: ourString,
            fret,
            midi,
            durationSec: durSec,
            technique,
            bendSemitones,
          };
          notes.push(tabNote);
        }

        if (notes.length > 0) {
          const isChord = notes.length >= 2;
          const chordName = isChord
            ? identifyChordName(notes.filter((n) => n.fret >= 0).map((n) => n.midi))
            : undefined;

          const ev: ChartEvent = {
            id: `at-${barIdx}-${events.length}`,
            timeSec,
            beat: beatPos,
            measureIndex: barIdx,
            durationSec: durSec,
            isChord,
            chordName,
            notes,
          };
          events.push(ev);

          for (const note of notes) {
            lastNoteByString.set(note.string, note);
            lastEventByString.set(note.string, ev);
          }
        }
      }
    }
  }

  events.sort((a, b) => a.timeSec - b.timeSec);

  const lastMeasureEnd = measures[measures.length - 1]?.endTimeSec ?? 2;
  const lastEventEnd = events.reduce((max, ev) => Math.max(max, ev.timeSec + ev.durationSec), 0);

  return {
    id: `at-${Date.now()}`,
    title: score.title?.trim() || track.name || 'Tablatura Importada',
    artist: score.artist?.trim() || 'Guitar Pro',
    sourceFormat,
    tuning,
    tuningName: findTuningPresetName(tuning),
    capo,
    bpm: initialBpm,
    tempoMap,
    timeSignatures:
      timeSignatures.length > 0 ? timeSignatures : [{ measure: 0, numerator: 4, denominator: 4 }],
    measures:
      measures.length > 0
        ? measures
        : [{ index: 0, startBeat: 0, endBeat: 4, startTimeSec: 0, endTimeSec: 2 }],
    events,
    durationSec: Math.max(lastMeasureEnd, lastEventEnd, 1),
  };
}
