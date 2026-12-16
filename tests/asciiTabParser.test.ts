import { describe, expect, it } from 'vitest';
import { parseAsciiTab } from '../src/parsers/asciiTabParser';

describe('asciiTabParser', () => {
  it('parses chords, 2-digit frets, techniques, PM lines, and multiple measures', () => {
    const raw = `
Título: Teste RockJão
Artista: Banda Teste
BPM: 120

[Intro]
  PM----------
e|----------------|--------12--15--|
B|----------------|12h15-----------|
G|--------5h7-----|----------------|
D|2---5---7p5-----|----7b9---------|
A|2---5-----------|----------------|
E|0---3-----------|------10--------|
`;

    const chart = parseAsciiTab(raw);
    expect(chart.title).toBe('Teste RockJão');
    expect(chart.artist).toBe('Banda Teste');
    expect(chart.bpm).toBe(120);
    expect(chart.measures).toHaveLength(2);
    expect(chart.measures[0].label).toBe('Intro');

    // Primeiro evento: power chord E5 (E0 + A2 + D2) com Palm Mute
    const first = chart.events[0];
    expect(first.isChord).toBe(true);
    expect(first.chordName).toBe('E5');
    expect(first.notes.map((n) => n.fret).sort((a, b) => a - b)).toEqual([0, 2, 2]);
    expect(first.notes.every((n) => n.technique === 'palmMute')).toBe(true);

    // Hammer-on e Pull-off no compasso 1
    const hammer = chart.events.find((e) => e.notes.some((n) => n.technique === 'hammer' && n.fret === 7));
    expect(hammer).toBeDefined();

    // Casas de 2 dígitos (10, 12, 15) nunca quebram em dígitos isolados
    const allFrets = chart.events.flatMap((e) => e.notes.map((n) => n.fret));
    expect(allFrets).toContain(10);
    expect(allFrets).toContain(12);
    expect(allFrets).toContain(15);

    // Bend 7b9 -> casa 7 com bendSemitones = 2, sem criar evento falso na casa 9
    const bendEvent = chart.events.find((e) => e.notes.some((n) => n.technique === 'bend'));
    expect(bendEvent).toBeDefined();
    const bendNote = bendEvent!.notes.find((n) => n.technique === 'bend')!;
    expect(bendNote.fret).toBe(7);
    expect(bendNote.bendSemitones).toBe(2);
    expect(allFrets).not.toContain(9);

    // Timestamps estritamente crescentes
    for (let i = 1; i < chart.events.length; i++) {
      expect(chart.events[i].timeSec).toBeGreaterThan(chart.events[i - 1].timeSec);
    }
  });

  it('infers Drop D tuning from string labels', () => {
    const raw = `
e|----------------|
B|----------------|
G|----------------|
D|0---------------|
A|0---------------|
D|0---------------|
`;
    const chart = parseAsciiTab(raw);
    expect(chart.tuningName).toBe('Drop D');
    expect(chart.tuning[5]).toBe(38); // D2
    expect(chart.events[0].notes.find((n) => n.string === 6)?.midi).toBe(38);
  });
});
