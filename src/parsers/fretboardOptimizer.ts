import { identifyChordName, stringFretToMidi } from '../core/musicTheory';
import type { ChartEvent, TabNote } from '../core/types';

export interface RawMidiGroup {
  timeSec: number;
  beat: number;
  measureIndex: number;
  durationSec: number;
  midis: number[];
}

interface CandidateVoicing {
  positions: { string: number; fret: number; midi: number }[];
  anchorFret: number;
  intrinsicCost: number;
}

function findFretOptionsForMidi(
  midi: number,
  tuning: number[],
  capo: number,
  maxFret = 22
): { string: number; fret: number; midi: number }[] {
  const options: { string: number; fret: number; midi: number }[] = [];
  for (let s = 1; s <= tuning.length; s++) {
    const fret = midi - tuning[s - 1] - capo;
    if (fret >= 0 && fret <= maxFret) {
      options.push({ string: s, fret, midi });
    }
  }
  return options;
}

function clampMidiToGuitarRange(midi: number, minMidi: number, maxMidi: number): number {
  let m = midi;
  while (m < minMidi) m += 12;
  while (m > maxMidi) m -= 12;
  return m;
}

function buildCandidatesForGroup(
  midis: number[],
  tuning: number[],
  capo: number
): CandidateVoicing[] {
  const minGuitarMidi = Math.min(...tuning) + capo;
  const maxGuitarMidi = Math.max(...tuning) + capo + 22;

  const uniqueMidis = Array.from(
    new Set(midis.map((m) => clampMidiToGuitarRange(m, minGuitarMidi, maxGuitarMidi)))
  )
    .sort((a, b) => a - b)
    .slice(0, 6);

  if (uniqueMidis.length === 1) {
    const opts = findFretOptionsForMidi(uniqueMidis[0], tuning, capo);
    if (opts.length === 0) {
      return [
        {
          positions: [{ string: 6, fret: 0, midi: uniqueMidis[0] }],
          anchorFret: 0,
          intrinsicCost: 10,
        },
      ];
    }
    return opts.map((opt) => ({
      positions: [opt],
      anchorFret: opt.fret,
      intrinsicCost: (opt.fret === 0 ? -0.5 : opt.fret * 0.12) + (opt.fret > 12 ? (opt.fret - 12) * 0.6 : 0),
    }));
  }

  // Acorde: busca atribuições em cordas distintas com abertura alcançável (<= 4 casas)
  const perNoteOpts = uniqueMidis.map((m) => findFretOptionsForMidi(m, tuning, capo));
  const results: CandidateVoicing[] = [];

  function dfs(
    idx: number,
    usedStrings: Set<number>,
    chosen: { string: number; fret: number; midi: number }[],
    minNonZero: number,
    maxNonZero: number
  ) {
    if (results.length >= 28) return;
    if (idx === perNoteOpts.length) {
      const nonZero = chosen.filter((c) => c.fret > 0).map((c) => c.fret);
      const span = nonZero.length > 1 ? Math.max(...nonZero) - Math.min(...nonZero) : 0;
      const anchor = nonZero.length > 0 ? Math.min(...nonZero) : 0;
      const openBonus = chosen.filter((c) => c.fret === 0).length * -0.45;
      const highPenalty = anchor > 12 ? (anchor - 12) * 0.7 : 0;
      results.push({
        positions: [...chosen],
        anchorFret: anchor,
        intrinsicCost: span * 1.1 + anchor * 0.18 + openBonus + highPenalty,
      });
      return;
    }

    for (const opt of perNoteOpts[idx]) {
      if (usedStrings.has(opt.string)) continue;
      const nextMin = opt.fret > 0 ? Math.min(minNonZero, opt.fret) : minNonZero;
      const nextMax = opt.fret > 0 ? Math.max(maxNonZero, opt.fret) : maxNonZero;
      if (nextMax >= 0 && nextMin <= 24 && nextMax - nextMin > 4) continue;

      usedStrings.add(opt.string);
      chosen.push(opt);
      dfs(idx + 1, usedStrings, chosen, nextMin, nextMax);
      chosen.pop();
      usedStrings.delete(opt.string);
    }
  }

  dfs(0, new Set(), [], 99, -1);

  if (results.length === 0) {
    // Fallback relaxado caso o acorde tenha abertura rara
    const fallback: { string: number; fret: number; midi: number }[] = [];
    const used = new Set<number>();
    for (let i = 0; i < uniqueMidis.length; i++) {
      const opt = perNoteOpts[i].find((o) => !used.has(o.string));
      if (opt) {
        used.add(opt.string);
        fallback.push(opt);
      }
    }
    if (fallback.length > 0) {
      const nonZero = fallback.filter((f) => f.fret > 0).map((f) => f.fret);
      results.push({
        positions: fallback,
        anchorFret: nonZero.length ? Math.min(...nonZero) : 0,
        intrinsicCost: 8,
      });
    }
  }

  return results;
}

/**
 * Usa Programação Dinâmica (Viterbi) para escolher posições (corda, casa) ergonômicas
 * sem saltos absurdos da mão esquerda ao importar arquivos MIDI.
 */
export function optimizeFretboardPositions(
  groups: RawMidiGroup[],
  tuning: number[],
  capo = 0
): ChartEvent[] {
  if (groups.length === 0) return [];

  const allCandidates = groups.map((g) => buildCandidatesForGroup(g.midis, tuning, capo));

  const dpCosts: number[][] = [];
  const backPointers: number[][] = [];

  dpCosts[0] = allCandidates[0].map((c) => c.intrinsicCost);
  backPointers[0] = allCandidates[0].map(() => -1);

  for (let t = 1; t < groups.length; t++) {
    const prevCands = allCandidates[t - 1];
    const curCands = allCandidates[t];
    dpCosts[t] = new Array(curCands.length).fill(Infinity);
    backPointers[t] = new Array(curCands.length).fill(0);

    for (let j = 0; j < curCands.length; j++) {
      const cur = curCands[j];
      for (let i = 0; i < prevCands.length; i++) {
        const prev = prevCands[i];
        const fretShift =
          cur.anchorFret === 0 || prev.anchorFret === 0
            ? Math.abs(cur.anchorFret - prev.anchorFret) * 0.35
            : Math.abs(cur.anchorFret - prev.anchorFret) * 1.4;

        const prevAvgStr =
          prev.positions.reduce((s, p) => s + p.string, 0) / Math.max(1, prev.positions.length);
        const curAvgStr =
          cur.positions.reduce((s, p) => s + p.string, 0) / Math.max(1, cur.positions.length);
        const stringJump = Math.abs(curAvgStr - prevAvgStr) * 0.25;

        const total = dpCosts[t - 1][i] + cur.intrinsicCost + fretShift + stringJump;
        if (total < dpCosts[t][j]) {
          dpCosts[t][j] = total;
          backPointers[t][j] = i;
        }
      }
    }
  }

  // Backtracking
  const chosenIndices = new Array<number>(groups.length);
  let bestLastIdx = 0;
  let bestLastCost = Infinity;
  const lastRow = dpCosts[groups.length - 1];
  for (let j = 0; j < lastRow.length; j++) {
    if (lastRow[j] < bestLastCost) {
      bestLastCost = lastRow[j];
      bestLastIdx = j;
    }
  }
  chosenIndices[groups.length - 1] = bestLastIdx;
  for (let t = groups.length - 1; t > 0; t--) {
    chosenIndices[t - 1] = backPointers[t][chosenIndices[t]];
  }

  return groups.map((g, idx) => {
    const candidate = allCandidates[idx][chosenIndices[idx]];
    const notes: TabNote[] = candidate.positions.map((pos) => ({
      string: pos.string,
      fret: pos.fret,
      midi: stringFretToMidi(pos.string, pos.fret, tuning, capo),
      durationSec: g.durationSec,
      technique: 'normal',
    }));

    const isChord = notes.length >= 2;
    return {
      id: `midi-${idx}`,
      timeSec: g.timeSec,
      beat: g.beat,
      measureIndex: g.measureIndex,
      durationSec: g.durationSec,
      isChord,
      chordName: isChord ? identifyChordName(notes.map((n) => n.midi)) : undefined,
      notes,
    };
  });
}
