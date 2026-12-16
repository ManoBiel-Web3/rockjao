import { describe, expect, it } from 'vitest';
import { midiToFreq } from '../src/core/musicTheory';
import type { AudioFrame } from '../src/core/types';
import { HitDetector } from '../src/game/hitDetector';
import { RiffRepeater } from '../src/game/riffRepeater';
import { parseAsciiTab } from '../src/parsers/asciiTabParser';

function makeMicNoteFrame(midi: number, isOnset: boolean, timestamp = 1.0): AudioFrame {
  return {
    timestamp,
    rms: 0.18,
    gateOpen: true,
    freq: midiToFreq(midi),
    midi,
    cents: 0,
    clarity: 0.96,
    isOnset,
    source: 'mic',
  };
}

describe('HitDetector & RiffRepeater', () => {
  it('scores perfect/good/miss and enforces onset on repeated identical notes while allowing hammer-on legato', () => {
    const chart = parseAsciiTab(`
BPM: 120
e|----------------|
B|----------------|
G|----------------|
D|----------------|
A|----------------|
E|0---0---0---5h7-|
`);
    // Com BPM=120, cada col=0.25 beat = 0.125s -> notas em 0s, 0.5s, 1.0s, 1.5s, 1.75s
    const detector = new HitDetector(chart);

    // Nota 1 (E2=40 em t=0.0): acerto perfeito em t=0.02
    const r1 = detector.processFrame(makeMicNoteFrame(40, true, 0.02), 0.02, 'mic-clean', 1.0, false, null);
    expect(r1?.judgement).toBe('perfect');

    // Nota 2 (também E2=40 em t=0.5): se sustentar sem onset (isOnset=false), NÃO deve pontuar!
    const sustainedNoOnset = detector.processFrame(
      makeMicNoteFrame(40, false, 0.5),
      0.5,
      'mic-clean',
      1.0,
      false,
      null
    );
    expect(sustainedNoOnset).toBeNull();

    // Com nova palhetada (isOnset=true) um pouco atrasado (+95ms), deve dar 'good'
    const t2 = chart.events[1].timeSec + 0.095;
    const r2 = detector.processFrame(makeMicNoteFrame(40, true, t2), t2, 'mic-clean', 1.0, false, null);
    expect(r2?.judgement).toBe('good');

    // Nota 3 passa sem tocar -> deve marcar 'miss' após janela
    const t3Miss = chart.events[2].timeSec + 0.25;
    detector.advanceTime(t3Miss, 1.0, false);
    expect(detector.getEventStatus(chart.events[2].id)).toBe('miss');

    // Nota 4 (casa 5 = A2=45) com onset, seguida de Nota 5 (casa 7 = B2=47 hammer-on) mesmo sem onset
    const t4 = chart.events[3].timeSec;
    const r4 = detector.processFrame(makeMicNoteFrame(45, true, t4), t4, 'mic-clean', 1.0, false, null);
    expect(r4?.judgement).toBe('perfect');

    const t5 = chart.events[4].timeSec;
    const r5 = detector.processFrame(makeMicNoteFrame(47, false, t5), t5, 'mic-clean', 1.0, false, null);
    expect(r5?.judgement).toBe('perfect');
  });

  it('pauses on target note in Wait Mode and advances when played', () => {
    const chart = parseAsciiTab(`
BPM: 120
e|----------------|
B|----------------|
G|----------------|
D|----------------|
A|----------------|
E|0-------3-------|
`);
    const detector = new HitDetector(chart);

    // Avança para além do tempo da primeira nota: Wait Mode trava na nota 0
    const waiting = detector.advanceTime(0.4, 1.0, true);
    expect(waiting?.id).toBe(chart.events[0].id);

    // Tocar nota errada (F#2 = 42) não destrava
    const wrong = detector.processFrame(makeMicNoteFrame(42, true, 0.4), 0.4, 'mic-clean', 0.75, true, waiting);
    expect(wrong).toBeNull();

    // Tocar nota certa (E2 = 40) destrava com perfect
    const hit = detector.processFrame(makeMicNoteFrame(40, true, 0.4), 0.4, 'mic-clean', 0.75, true, waiting);
    expect(hit?.judgement).toBe('perfect');

    // Agora não há mais bloqueio até chegar na nota 2
    expect(detector.advanceTime(0.45, 1.0, true)).toBeNull();
  });

  it('manages RiffRepeater bounds and auto-level-up', () => {
    const chart = parseAsciiTab(`
BPM: 100
e|----------------|----------------|----------------|----------------|
B|----------------|----------------|----------------|----------------|
G|----------------|----------------|----------------|----------------|
D|----------------|----------------|----------------|----------------|
A|----------------|----------------|----------------|----------------|
E|0---------------|2---------------|3---------------|5---------------|
`);
    const rep = new RiffRepeater();
    rep.update({ enabled: true, startMeasure: 1, endMeasure: 2, speed: 0.7, autoLevelUp: true }, chart);
    const bounds = rep.getLoopBounds(chart);
    expect(bounds.startTimeSec).toBeCloseTo(chart.measures[1].startTimeSec, 3);
    expect(bounds.endTimeSec).toBeCloseTo(chart.measures[2].endTimeSec, 3);

    const lowPass = rep.evaluateLoopPass(75);
    expect(lowPass.leveledUp).toBe(false);
    expect(lowPass.newSpeed).toBe(0.7);

    const goodPass = rep.evaluateLoopPass(95);
    expect(goodPass.leveledUp).toBe(true);
    expect(goodPass.newSpeed).toBe(0.75);
  });
});
