import { freqToMidiFloat, midiToFreq } from '../core/musicTheory';
import type { AudioProfile } from '../core/types';

export const CHORD_MIDI_MIN = 36; // C2
export const CHORD_MIDI_MAX = 88; // E6
export const CHORD_MIDI_COUNT = CHORD_MIDI_MAX - CHORD_MIDI_MIN + 1;

export interface YinOptions {
  minFreq?: number;
  maxFreq?: number;
  threshold?: number;
}

export interface YinResult {
  freq: number;
  clarity: number;
  midi: number;
  midiFloat: number;
  cents: number;
}

export function computeRms(buf: Float32Array): number {
  if (buf.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i];
    sum += v * v;
  }
  return Math.sqrt(sum / buf.length);
}

/**
 * Detector monofônico YIN (De Cheveigné & Kawahara) com CMNDF e interpolação parabólica.
 * Janela recomendada >= 2048 amostras a 48kHz para evitar erro de oitava na corda E2 (82.4Hz).
 */
export function detectPitchYin(
  buf: Float32Array,
  sampleRate: number,
  opts: YinOptions = {}
): YinResult | null {
  const minFreq = opts.minFreq ?? 60;
  const maxFreq = opts.maxFreq ?? 1400;
  const threshold = opts.threshold ?? 0.16;

  const halfLen = Math.floor(buf.length / 2);
  const minTau = Math.max(2, Math.floor(sampleRate / maxFreq));
  const maxTau = Math.min(halfLen - 1, Math.ceil(sampleRate / minFreq));
  if (maxTau <= minTau + 2) return null;

  const yinBuffer = new Float32Array(maxTau + 1);
  yinBuffer[0] = 1;

  let runningSum = 0;
  for (let tau = 1; tau <= maxTau; tau++) {
    let diffSum = 0;
    for (let j = 0; j < halfLen; j++) {
      const delta = buf[j] - buf[j + tau];
      diffSum += delta * delta;
    }
    runningSum += diffSum;
    yinBuffer[tau] = runningSum > 0 ? (diffSum * tau) / runningSum : 1;
  }

  let tauEstimate = -1;
  for (let tau = minTau; tau <= maxTau; tau++) {
    if (yinBuffer[tau] < threshold) {
      while (tau + 1 <= maxTau && yinBuffer[tau + 1] < yinBuffer[tau]) {
        tau++;
      }
      tauEstimate = tau;
      break;
    }
  }

  if (tauEstimate === -1) return null;

  let betterTau = tauEstimate;
  if (tauEstimate > minTau && tauEstimate < maxTau) {
    const s0 = yinBuffer[tauEstimate - 1];
    const s1 = yinBuffer[tauEstimate];
    const s2 = yinBuffer[tauEstimate + 1];
    const denom = 2 * (2 * s1 - s2 - s0);
    if (Math.abs(denom) > 1e-12) {
      const shift = (s2 - s0) / denom;
      if (Math.abs(shift) <= 1) {
        betterTau += shift;
      }
    }
  }

  const freq = sampleRate / betterTau;
  if (!Number.isFinite(freq) || freq < minFreq || freq > maxFreq) return null;

  const clarity = Math.max(0, Math.min(1, 1 - yinBuffer[tauEstimate]));
  const midiFloat = freqToMidiFloat(freq);
  const midi = Math.round(midiFloat);
  const cents = (midiFloat - midi) * 100;

  return { freq, clarity, midi, midiFloat, cents };
}

function getHarmonicWeights(profile: AudioProfile): number[] {
  if (profile === 'mic-distorted') {
    return [0.85, 0.85, 0.65, 0.45];
  }
  if (profile === 'interface-direct') {
    return [1.0, 0.72, 0.45, 0.25];
  }
  return [1.0, 0.75, 0.5, 0.28];
}

function sampleBandPeak(
  linearAmp: Float32Array,
  targetFreq: number,
  binHz: number
): number {
  const exactBin = targetFreq / binHz;
  const centerBin = Math.round(exactBin);
  if (centerBin < 1 || centerBin >= linearAmp.length - 1) return 0;

  // Para graves (<180Hz) evita vazar para semitom vizinho (~5Hz vs ~5.86Hz/bin)
  const toleranceHz = targetFreq * 0.029;
  const binSpan = Math.floor(toleranceHz / binHz);
  let peak = linearAmp[centerBin];
  if (binSpan >= 1) {
    for (let b = Math.max(1, centerBin - binSpan); b <= Math.min(linearAmp.length - 1, centerBin + binSpan); b++) {
      if (linearAmp[b] > peak) peak = linearAmp[b];
    }
  } else {
    // Interpolação leve com o bin adjacente mais próximo da frequência exata
    const frac = exactBin - centerBin;
    const neighborBin = frac >= 0 ? centerBin + 1 : centerBin - 1;
    if (neighborBin >= 1 && neighborBin < linearAmp.length) {
      const weight = Math.min(0.6, Math.abs(frac));
      peak = Math.max(peak, linearAmp[neighborBin] * (0.45 + weight * 0.55));
    }
  }
  return peak;
}

export interface HarmonicProfileResult {
  noteEnergies: Float32Array;
  chroma: Float32Array;
  noiseFloorLinear: number;
}

/**
 * Converte espectro FFT (em dB) para energia harmônica por nota MIDI (C2..E6) e chromagrama (12 PCs).
 */
export function computeHarmonicProfile(
  fftDb: Float32Array,
  sampleRate: number,
  fftSize: number,
  profile: AudioProfile
): HarmonicProfileResult {
  const binCount = fftDb.length;
  const binHz = sampleRate / fftSize;
  const linearAmp = new Float32Array(binCount);

  const minBandBin = Math.max(1, Math.floor(65 / binHz));
  const maxBandBin = Math.min(binCount - 1, Math.ceil(3500 / binHz));
  const bandSamples: number[] = [];

  for (let k = 0; k < binCount; k++) {
    const db = fftDb[k];
    const amp = db <= -120 || !Number.isFinite(db) ? 0 : Math.pow(10, db / 20);
    linearAmp[k] = amp;
    if (k >= minBandBin && k <= maxBandBin) {
      bandSamples.push(amp);
    }
  }

  bandSamples.sort((a, b) => a - b);
  const floorIdx = Math.floor(bandSamples.length * 0.35);
  const noiseFloorLinear = bandSamples.length > 0 ? Math.max(1e-6, bandSamples[floorIdx]) : 1e-5;

  const weights = getHarmonicWeights(profile);
  const noteEnergies = new Float32Array(CHORD_MIDI_COUNT);
  const chroma = new Float32Array(12);

  for (let m = CHORD_MIDI_MIN; m <= CHORD_MIDI_MAX; m++) {
    const f0 = midiToFreq(m);
    let weightedSum = 0;
    let weightTotal = 0;

    for (let h = 0; h < weights.length; h++) {
      const freq = f0 * (h + 1);
      if (freq > sampleRate * 0.45 || freq > 4500) break;
      const amp = sampleBandPeak(linearAmp, freq, binHz);
      weightedSum += amp * weights[h];
      weightTotal += weights[h];
    }

    const energy = weightTotal > 0 ? weightedSum / weightTotal : 0;
    noteEnergies[m - CHORD_MIDI_MIN] = energy;

    const pc = ((m % 12) + 12) % 12;
    if (energy > chroma[pc]) {
      chroma[pc] = energy;
    }
  }

  return { noteEnergies, chroma, noiseFloorLinear };
}

export interface ChordMatchResult {
  matched: boolean;
  score: number;
  matchedPcs: number[];
  missingPcs: number[];
}

/**
 * Avalia se um acorde esperado está soando no espectro analisado.
 */
export function matchChord(
  expectedMidis: number[],
  noteEnergies: Float32Array,
  chroma: Float32Array,
  noiseFloorLinear: number,
  profile: AudioProfile
): ChordMatchResult {
  const validMidis = expectedMidis.filter((m) => m >= CHORD_MIDI_MIN && m <= CHORD_MIDI_MAX);
  if (validMidis.length === 0) {
    return { matched: false, score: 0, matchedPcs: [], missingPcs: [] };
  }

  const sortedMidis = [...validMidis].sort((a, b) => a - b);
  const bassPc = ((sortedMidis[0] % 12) + 12) % 12;
  const expectedPcs = Array.from(new Set(sortedMidis.map((m) => ((m % 12) + 12) % 12)));

  let maxChroma = 0;
  let totalChroma = 0;
  for (let pc = 0; pc < 12; pc++) {
    if (chroma[pc] > maxChroma) maxChroma = chroma[pc];
    totalChroma += chroma[pc];
  }

  const snrMultiplier = profile === 'mic-distorted' ? 2.4 : 2.8;
  const minAbsolute = Math.max(noiseFloorLinear * snrMultiplier, 0.0012);

  if (maxChroma < minAbsolute || totalChroma <= 1e-6) {
    return { matched: false, score: 0, matchedPcs: [], missingPcs: expectedPcs };
  }

  // Energia específica das notas esperadas (ou sua classe de altura no chromagrama)
  let peakExpected = 0;
  const pcScoreMap = new Map<number, number>();
  for (const m of sortedMidis) {
    const pc = ((m % 12) + 12) % 12;
    const noteE = noteEnergies[m - CHORD_MIDI_MIN] ?? 0;
    const best = Math.max(noteE, chroma[pc] * 0.9);
    const prev = pcScoreMap.get(pc) ?? 0;
    if (best > prev) pcScoreMap.set(pc, best);
    if (best > peakExpected) peakExpected = best;
  }

  const relThreshold = profile === 'mic-distorted' ? 0.16 : 0.22;
  const matchedPcs: number[] = [];
  const missingPcs: number[] = [];
  let expectedEnergySum = 0;

  for (const pc of expectedPcs) {
    const val = pcScoreMap.get(pc) ?? chroma[pc];
    expectedEnergySum += chroma[pc];
    if (val >= minAbsolute && val >= maxChroma * relThreshold) {
      matchedPcs.push(pc);
    } else {
      missingPcs.push(pc);
    }
  }

  // Permite que o 3º harmônico (5ª justa) natural das notas esperadas não penalize pureza
  const naturalFifthPcs = new Set(expectedPcs.map((pc) => (pc + 7) % 12));
  let outsideEnergy = 0;
  let maxUnexpected = 0;
  for (let pc = 0; pc < 12; pc++) {
    if (expectedPcs.includes(pc)) continue;
    const weight = naturalFifthPcs.has(pc) ? 0.35 : 1.0;
    outsideEnergy += chroma[pc] * weight;
    if (!naturalFifthPcs.has(pc) && chroma[pc] > maxUnexpected) {
      maxUnexpected = chroma[pc];
    }
  }

  const recall = matchedPcs.length / expectedPcs.length;
  const requiredRecall = expectedPcs.length <= 2 ? 1.0 : 0.67;
  const bassPresent = matchedPcs.includes(bassPc);
  const purity = expectedEnergySum / Math.max(1e-6, expectedEnergySum + outsideEnergy);
  const minPurity = profile === 'mic-distorted' ? 0.42 : 0.48;
  const unexpectedTooStrong = maxUnexpected > peakExpected * 1.15;

  const score = Math.max(0, Math.min(1, recall * 0.6 + purity * 0.4));
  const matched =
    recall >= requiredRecall &&
    (bassPresent || expectedPcs.length >= 4) &&
    purity >= minPurity &&
    !unexpectedTooStrong;

  return { matched, score, matchedPcs, missingPcs };
}
