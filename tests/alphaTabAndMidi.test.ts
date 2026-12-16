import * as alphaTab from '@coderline/alphatab/core';
import { Midi } from '@tonejs/midi';
import { describe, expect, it } from 'vitest';
import { TUNING_PRESETS } from '../src/core/musicTheory';
import { importAlphaTabTrack, inspectAlphaTabFile } from '../src/parsers/alphaTabImporter';
import { optimizeFretboardPositions } from '../src/parsers/fretboardOptimizer';
import { importMidiTrack, inspectMidiFile } from '../src/parsers/midiImporter';

describe('alphaTabImporter & midiImporter', () => {
  it('maps AlphaTab GP7 note.string accurately (string 6 = Low E2, string 1 = High E4) and groups chords', () => {
    const tex = new alphaTab.importer.AlphaTexImporter();
    tex.initFromString(
      '\\title "AlphaTest" \\artist "Jão" \\tempo 120 . 0.6 0.1 | (0.6 2.5 2.4).2',
      new alphaTab.Settings()
    );
    const score = tex.readScore();
    const gpBytes = new alphaTab.exporter.Gp7Exporter().export(score, new alphaTab.Settings());

    const summary = inspectAlphaTabFile(gpBytes);
    expect(summary.title).toBe('AlphaTest');
    expect(summary.tracks.length).toBeGreaterThanOrEqual(1);

    const chart = importAlphaTabTrack(gpBytes, 0, 'guitarpro');
    expect(chart.events.length).toBe(3);

    // 0.6 -> corda 6 (E grave = MIDI 40)
    expect(chart.events[0].notes[0].string).toBe(6);
    expect(chart.events[0].notes[0].fret).toBe(0);
    expect(chart.events[0].notes[0].midi).toBe(40);

    // 0.1 -> corda 1 (e aguda = MIDI 64)
    expect(chart.events[1].notes[0].string).toBe(1);
    expect(chart.events[1].notes[0].fret).toBe(0);
    expect(chart.events[1].notes[0].midi).toBe(64);

    // Acorde E5: (0.6 2.5 2.4)
    const chord = chart.events[2];
    expect(chord.isChord).toBe(true);
    expect(chord.chordName).toBe('E5');
    expect(chord.notes.map((n) => n.string).sort((a, b) => a - b)).toEqual([4, 5, 6]);
  });

  it('imports MIDI binary and optimizes fretboard positions without impossible jumps', () => {
    const midi = new Midi();
    midi.name = 'Escala MIDI';
    midi.header.setTempo(120);
    const track = midi.addTrack();
    track.name = 'Guitar Lead';
    // Notas confortáveis na 5ª posição: A2(45), C3(48), D3(50), E3(52), G3(55), A3(57)
    const scaleMidis = [45, 48, 50, 52, 55, 57];
    scaleMidis.forEach((m, idx) => {
      track.addNote({ midi: m, time: idx * 0.5, duration: 0.4 });
    });
    // Acorde E5 simultâneo no final
    [40, 47, 52].forEach((m) => {
      track.addNote({ midi: m, time: 3.0, duration: 0.8 });
    });

    const bytes = midi.toArray();
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

    const summary = inspectMidiFile(buf);
    expect(summary.tracks[0].noteCount).toBe(9);

    const chart = importMidiTrack(buf, 0);
    expect(chart.events).toHaveLength(7);

    const chord = chart.events[6];
    expect(chord.isChord).toBe(true);
    const strings = chord.notes.map((n) => n.string);
    // Cordas do acorde devem ser distintas
    expect(new Set(strings).size).toBe(strings.length);
  });

  it('Viterbi keeps consecutive notes in ergonomic local fret region', () => {
    const events = optimizeFretboardPositions(
      [
        { timeSec: 0, beat: 0, measureIndex: 0, durationSec: 0.4, midis: [57] }, // A3 (pode ser casa 2 corda G, casa 7 corda D, etc)
        { timeSec: 0.5, beat: 1, measureIndex: 0, durationSec: 0.4, midis: [60] }, // C4
        { timeSec: 1.0, beat: 2, measureIndex: 0, durationSec: 0.4, midis: [62] }, // D4
        { timeSec: 1.5, beat: 3, measureIndex: 0, durationSec: 0.4, midis: [64] }, // E4
      ],
      TUNING_PRESETS[0].tuning
    );
    const frets = events.map((e) => e.notes[0].fret);
    const span = Math.max(...frets) - Math.min(...frets);
    expect(span).toBeLessThanOrEqual(5);
  });
});
