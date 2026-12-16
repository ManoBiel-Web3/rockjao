import { midiToNoteName } from '../core/musicTheory';
import type { TabChart } from '../core/types';

export function exportChartToAscii(chart: TabChart): string {
  const header = [
    `Título: ${chart.title}`,
    `Artista: ${chart.artist}`,
    `BPM: ${Math.round(chart.bpm)}`,
    `Afinação: ${chart.tuningName}`,
    '',
  ];

  const stringLabels = chart.tuning.map((midi, idx) => {
    const name = midiToNoteName(midi, false);
    if (idx === 0 && name === 'E') return 'e';
    return name.padEnd(2, ' ').slice(0, 2);
  });

  const measuresPerSystem = 4;
  const slotsPerMeasure = 16;
  const lines: string[] = [...header];

  for (let mStart = 0; mStart < chart.measures.length; mStart += measuresPerSystem) {
    const mEnd = Math.min(chart.measures.length, mStart + measuresPerSystem);
    const stringRows = Array.from({ length: 6 }, (_, s) => `${stringLabels[s].trimEnd()}|`);

    for (let m = mStart; m < mEnd; m++) {
      const measure = chart.measures[m];
      const measureLen = Math.max(0.5, measure.endBeat - measure.startBeat);
      const grid = Array.from({ length: 6 }, () => new Array<string>(slotsPerMeasure).fill('--'));

      const mEvents = chart.events.filter((ev) => ev.measureIndex === m);
      for (const ev of mEvents) {
        const rel = Math.max(0, Math.min(0.999, (ev.beat - measure.startBeat) / measureLen));
        const slot = Math.min(slotsPerMeasure - 1, Math.round(rel * slotsPerMeasure));
        for (const note of ev.notes) {
          const sIdx = Math.max(0, Math.min(5, note.string - 1));
          const txt = note.fret < 0 ? 'x' : String(note.fret);
          const suffix =
            note.technique === 'bend'
              ? 'b'
              : note.technique === 'vibrato'
                ? '~'
                : '';
          const cell = `${txt}${suffix}`;
          grid[sIdx][slot] = cell.length === 1 ? `${cell}-` : cell.slice(0, 2);
        }
      }

      for (let s = 0; s < 6; s++) {
        stringRows[s] += `${grid[s].join('')}|`;
      }
    }

    const section = chart.measures[mStart]?.label;
    if (section) lines.push(`[${section}]`);
    lines.push(...stringRows, '');
  }

  return lines.join('\n').trim() + '\n';
}

export function exportChartToJson(chart: TabChart): string {
  return JSON.stringify(chart, null, 2);
}
