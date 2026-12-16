import {
  beatToSeconds,
  identifyChordName,
  stringFretToMidi,
  TUNING_PRESETS,
} from '../core/musicTheory';
import type {
  ChartEvent,
  MeasureMeta,
  NoteTechnique,
  TabChart,
  TabNote,
  TempoPoint,
} from '../core/types';

export interface AsciiParseOptions {
  id?: string;
  title?: string;
  artist?: string;
  bpm?: number;
  tuning?: number[];
  tuningName?: string;
  beatsPerMeasure?: number;
}

const NOTE_LETTER_TO_PC: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

function parseStringTuningLabel(label: string, stringIndexFromTop: number): number | null {
  const match = label.trim().match(/^([A-Ga-g])([#b]?)$/);
  if (!match) return null;
  const letter = match[1].toUpperCase();
  const accidental = match[2];
  let pc = NOTE_LETTER_TO_PC[letter];
  if (pc === undefined) return null;
  if (accidental === '#') pc = (pc + 1) % 12;
  if (accidental === 'b') pc = (pc + 11) % 12;

  // Oitava padrão por corda (1=e4=64, 2=B3=59, 3=G3=55, 4=D3=50, 5=A2=45, 6=E2=40)
  const std = [64, 59, 55, 50, 45, 40][stringIndexFromTop];
  let best = std;
  let bestDist = 999;
  for (let oct = 1; oct <= 5; oct++) {
    const candidate = (oct + 1) * 12 + pc;
    const dist = Math.abs(candidate - std);
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

function inferTuningFromLabels(labels: string[]): { tuning: number[]; name: string } | null {
  if (labels.length !== 6) return null;
  // Padrão clássico e|B|G|D|A|E|
  if (
    labels[0] === 'e' &&
    labels[1].toUpperCase() === 'B' &&
    labels[2].toUpperCase() === 'G' &&
    labels[3].toUpperCase() === 'D' &&
    labels[4].toUpperCase() === 'A' &&
    labels[5] === 'E'
  ) {
    return { tuning: [...TUNING_PRESETS[0].tuning], name: TUNING_PRESETS[0].name };
  }

  const parsed = labels.map((lbl, idx) => parseStringTuningLabel(lbl, idx));
  if (parsed.some((n) => n === null)) return null;
  const tuning = parsed as number[];
  const preset = TUNING_PRESETS.find((p) => p.tuning.every((m, idx) => m === tuning[idx]));
  return {
    tuning,
    name: preset ? preset.name : labels.slice().reverse().join(' '),
  };
}

interface RawBlock {
  labels: string[];
  lines: string[];
  pmLine?: string;
  sectionLabel?: string;
}

function extractBlocks(rawText: string): {
  blocks: RawBlock[];
  detectedBpm?: number;
  detectedTitle?: string;
  detectedArtist?: string;
} {
  const rawLines = rawText.replace(/\r\n/g, '\n').split('\n');
  let detectedBpm: number | undefined;
  let detectedTitle: string | undefined;
  let detectedArtist: string | undefined;
  let pendingSection: string | undefined;

  const blocks: RawBlock[] = [];
  const tabLineRegex = /^\s*([A-Ga-g][#b]?)\s*\|(.*)$/;

  let i = 0;
  while (i < rawLines.length) {
    const line = rawLines[i];
    const trimmed = line.trim();

    const bpmMatch = trimmed.match(/^(?:bpm|tempo)\s*[:=]\s*(\d{2,3})/i);
    if (bpmMatch) {
      const val = Number(bpmMatch[1]);
      if (val >= 30 && val <= 300) detectedBpm = val;
    }

    const titleMatch = trimmed.match(/^(?:t[ií]tulo|title|m[uú]sica|song)\s*[:=]\s*(.+)$/i);
    if (titleMatch) {
      detectedTitle = titleMatch[1].trim();
    }

    const artistMatch = trimmed.match(/^(?:artista|artist|banda)\s*[:=]\s*(.+)$/i);
    if (artistMatch) {
      detectedArtist = artistMatch[1].trim();
    }

    const sectionMatch = trimmed.match(/^\[([^\]]+)\]$/);
    if (sectionMatch) {
      pendingSection = sectionMatch[1].trim();
    }

    if (tabLineRegex.test(line) && i + 5 < rawLines.length) {
      const candidateLines = rawLines.slice(i, i + 6);
      const parsedMatches = candidateLines.map((cl) => cl.match(tabLineRegex));
      if (parsedMatches.every((m) => m !== null)) {
        const labels = parsedMatches.map((m) => m![1]);
        const bodies = parsedMatches.map((m) => {
          // Remove anotações ao fim como "| x2" mantendo a barra final
          return m![2].replace(/\|\s*[x×]\s*\d+\s*$/i, '|');
        });

        let pmLine: string | undefined;
        if (i > 0) {
          const prev = rawLines[i - 1];
          if (/PM/i.test(prev) && /\|/.test(prev)) {
            const pmMatch = prev.match(/^\s*[^|]*\|(.*)$/);
            if (pmMatch) pmLine = pmMatch[1];
          } else if (/\bPM\b/i.test(prev)) {
            const pipeOffset = line.indexOf('|');
            pmLine = pipeOffset >= 0 ? prev.slice(pipeOffset + 1) : prev;
          }
        }

        blocks.push({
          labels,
          lines: bodies,
          pmLine,
          sectionLabel: pendingSection,
        });
        pendingSection = undefined;
        i += 6;
        continue;
      }
    }

    i++;
  }

  return { blocks, detectedBpm, detectedTitle, detectedArtist };
}

function splitMeasureSegments(block: RawBlock): {
  measureSegments: string[][];
  pmSegments: (string | undefined)[];
} {
  const splitLine = (s: string): string[] => {
    const parts = s.split('|');
    // Remove último pedaço vazio se terminar com '|'
    if (parts.length > 1 && parts[parts.length - 1].trim() === '') {
      parts.pop();
    }
    return parts.filter((p) => p.length > 0);
  };

  const perString = block.lines.map(splitLine);
  const measureCount = Math.max(1, Math.min(...perString.map((arr) => arr.length)));

  const pmParts = block.pmLine ? block.pmLine.split('|') : [];
  const measureSegments: string[][] = [];
  const pmSegments: (string | undefined)[] = [];

  for (let m = 0; m < measureCount; m++) {
    const segs = perString.map((arr) => arr[m] ?? '');
    // Ignora segmentos que sejam apenas espaços em branco
    if (segs.every((seg) => seg.trim().length === 0)) continue;
    measureSegments.push(segs);
    pmSegments.push(pmParts[m]);
  }

  return { measureSegments, pmSegments };
}

export function parseAsciiTab(rawText: string, options: AsciiParseOptions = {}): TabChart {
  const { blocks, detectedBpm, detectedTitle, detectedArtist } = extractBlocks(rawText);

  const bpm = options.bpm ?? detectedBpm ?? 110;
  const beatsPerMeasure = options.beatsPerMeasure ?? 4;
  const tempoMap: TempoPoint[] = [{ beat: 0, bpm }];

  let tuning = options.tuning ? [...options.tuning] : [...TUNING_PRESETS[0].tuning];
  let tuningName = options.tuningName ?? TUNING_PRESETS[0].name;

  if (!options.tuning && blocks.length > 0) {
    const inferred = inferTuningFromLabels(blocks[0].labels);
    if (inferred) {
      tuning = inferred.tuning;
      tuningName = inferred.name;
    }
  }

  const events: ChartEvent[] = [];
  const measures: MeasureMeta[] = [];
  let measureIdx = 0;

  for (const block of blocks) {
    const { measureSegments, pmSegments } = splitMeasureSegments(block);

    for (let m = 0; m < measureSegments.length; m++) {
      const segs = measureSegments[m];
      const pmSeg = pmSegments[m];
      const width = Math.max(...segs.map((s) => s.length), 1);
      const startBeat = measureIdx * beatsPerMeasure;
      const endBeat = startBeat + beatsPerMeasure;

      measures.push({
        index: measureIdx,
        startBeat,
        endBeat,
        startTimeSec: beatToSeconds(startBeat, tempoMap, bpm),
        endTimeSec: beatToSeconds(endBeat, tempoMap, bpm),
        label: m === 0 ? block.sectionLabel : undefined,
      });

      const consumedUntil = [-1, -1, -1, -1, -1, -1];
      const measureColEvents: { col: number; notes: TabNote[] }[] = [];

      for (let col = 0; col < width; col++) {
        const colNotes: TabNote[] = [];

        for (let s = 0; s < 6; s++) {
          if (col <= consumedUntil[s]) continue;
          const line = segs[s] ?? '';
          const ch = line[col] ?? '-';

          if (ch === 'x' || ch === 'X') {
            colNotes.push({
              string: s + 1,
              fret: -1,
              midi: tuning[s],
              durationSec: 0.25,
              technique: 'dead',
            });
            continue;
          }

          if (ch >= '0' && ch <= '9') {
            let fretStr = ch;
            let endCol = col;
            const nextCh = line[col + 1];
            if (nextCh && nextCh >= '0' && nextCh <= '9') {
              const twoDigit = Number(ch + nextCh);
              if (twoDigit <= 24) {
                fretStr = ch + nextCh;
                endCol = col + 1;
              }
            }
            const fret = Number(fretStr);
            consumedUntil[s] = endCol;

            let technique: NoteTechnique = 'normal';
            let bendSemitones: number | undefined;
            let slideTargetFret: number | undefined;

            const prevCh = col > 0 ? line[col - 1] : '';
            if (prevCh === 'h' || prevCh === 'H') technique = 'hammer';
            else if (prevCh === 'p' || prevCh === 'P') technique = 'pull';
            else if (prevCh === '/') technique = 'slideUp';
            else if (prevCh === '\\') technique = 'slideDown';

            const afterCh = line[endCol + 1] ?? '';
            if (afterCh === 'b' || afterCh === 'B') {
              technique = 'bend';
              // Verifica alvo explícito do bend (ex: 7b9 ou 10b12)
              const targetMatch = line.slice(endCol + 2).match(/^(\d{1,2})/);
              if (targetMatch) {
                const targetFret = Number(targetMatch[1]);
                bendSemitones = Math.max(1, Math.min(3, targetFret - fret));
                consumedUntil[s] = endCol + 1 + targetMatch[1].length;
              } else {
                bendSemitones = 2;
              }
            } else if (afterCh === '~') {
              if (technique === 'normal') technique = 'vibrato';
            } else if (afterCh === '/') {
              const nextMatch = line.slice(endCol + 2).match(/^(\d{1,2})/);
              if (nextMatch) slideTargetFret = Number(nextMatch[1]);
            }

            if (technique === 'normal' && pmSeg) {
              const pmChar = pmSeg[col] ?? '';
              if (pmChar === 'P' || pmChar === 'M' || pmChar === '-' || pmChar === '.') {
                technique = 'palmMute';
              }
            }

            colNotes.push({
              string: s + 1,
              fret,
              midi: stringFretToMidi(s + 1, fret, tuning),
              durationSec: 0.35,
              technique,
              bendSemitones,
              slideTargetFret,
            });
          }
        }

        if (colNotes.length > 0) {
          measureColEvents.push({ col, notes: colNotes });
        }
      }

      // Converte colunas para beats quantizados preservando ordem estrita
      let lastAssignedBeat = startBeat - 0.125;
      const quantStep = width % 3 === 0 && width % 4 !== 0 ? 1 / 3 : 0.25;

      for (let idx = 0; idx < measureColEvents.length; idx++) {
        const ce = measureColEvents[idx];
        const rawOffset = (ce.col / Math.max(1, width)) * beatsPerMeasure;
        let beatOffset = Math.round(rawOffset / quantStep) * quantStep;
        if (beatOffset >= beatsPerMeasure) {
          beatOffset = beatsPerMeasure - quantStep;
        }
        let absBeat = startBeat + beatOffset;
        if (absBeat <= lastAssignedBeat) {
          absBeat = Math.min(endBeat - 0.125, lastAssignedBeat + 0.25);
        }
        lastAssignedBeat = absBeat;

        const timeSec = beatToSeconds(absBeat, tempoMap, bpm);
        const isChord = ce.notes.length >= 2;
        const chordName = isChord
          ? identifyChordName(ce.notes.filter((n) => n.fret >= 0).map((n) => n.midi))
          : undefined;

        events.push({
          id: `ev-${measureIdx}-${idx}`,
          timeSec,
          beat: absBeat,
          measureIndex: measureIdx,
          durationSec: 0.4,
          isChord,
          chordName,
          notes: ce.notes,
        });
      }

      measureIdx++;
    }
  }

  // Fallback se o texto não tiver tablatura válida ainda
  if (measures.length === 0) {
    measures.push({
      index: 0,
      startBeat: 0,
      endBeat: beatsPerMeasure,
      startTimeSec: 0,
      endTimeSec: beatToSeconds(beatsPerMeasure, tempoMap, bpm),
    });
  }

  // Calcula durações naturais entre eventos consecutivos
  for (let i = 0; i < events.length; i++) {
    const cur = events[i];
    const next = events[i + 1];
    const measureEnd = measures[cur.measureIndex]?.endTimeSec ?? cur.timeSec + 0.5;
    const gap = next ? next.timeSec - cur.timeSec : measureEnd - cur.timeSec;
    const dur = Math.max(0.16, Math.min(2.4, gap * 0.92));
    cur.durationSec = dur;
    for (const note of cur.notes) {
      note.durationSec = dur;
    }
  }

  const lastMeasureEnd = measures[measures.length - 1]?.endTimeSec ?? 2;
  const lastEventEnd = events.reduce((m, e) => Math.max(m, e.timeSec + e.durationSec), 0);

  return {
    id: options.id ?? `ascii-${Date.now()}`,
    title: options.title?.trim() || detectedTitle || 'Tablatura Importada',
    artist: options.artist?.trim() || detectedArtist || 'ASCII Tab',
    sourceFormat: 'ascii',
    tuning,
    tuningName,
    capo: 0,
    bpm,
    tempoMap,
    timeSignatures: [{ measure: 0, numerator: beatsPerMeasure, denominator: 4 }],
    measures,
    events,
    durationSec: Math.max(lastMeasureEnd, lastEventEnd, 1),
  };
}
