import { describe, expect, it } from 'vitest';
import { computeHarmonicProfile, detectPitchYin, matchChord } from '../src/audio/pitchMath';
import { freqToMidiFloat, midiToFreq } from '../src/core/musicTheory';

function generateGuitarWave(
  freqs: number[],
  sampleRate: number,
  length: number,
  distorted = false
): Float32Array {
  const buf = new Float32Array(length);
  const harmonicWeights = [1.0, 0.78, 0.52, 0.3];

  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    let s = 0;
    for (const f of freqs) {
      for (let h = 0; h < harmonicWeights.length; h++) {
        s += Math.sin(2 * Math.PI * f * (h + 1) * t) * harmonicWeights[h];
      }
    }
    s /= Math.max(1, freqs.length) * 1.4;
    if (distorted) {
      s = Math.tanh(s * 3.8);
    }
    buf[i] = s;
  }
  return buf;
}

/**
 * FFT Radix-2 pura para gerar espectros em dB exatamente como AnalyserNode(fftSize=8192).
 */
function computeFftDb(signal: Float32Array): Float32Array {
  const n = signal.length;
  const re = new Float32Array(n);
  const im = new Float32Array(n);

  // Janela de Hann + cópia
  for (let i = 0; i < n; i++) {
    const hann = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
    re[i] = signal[i] * hann;
  }

  // Bit reversal
  let j = 0;
  for (let i = 0; i < n; i++) {
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
    }
    let m = n >> 1;
    while (m >= 1 && j >= m) {
      j -= m;
      m >>= 1;
    }
    j += m;
  }

  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = (-2 * Math.PI) / size;
    for (let i = 0; i < n; i += size) {
      for (let k = 0; k < half; k++) {
        const angle = step * k;
        const wr = Math.cos(angle);
        const wi = Math.sin(angle);
        const tr = wr * re[i + k + half] - wi * im[i + k + half];
        const ti = wr * im[i + k + half] + wi * re[i + k + half];
        re[i + k + half] = re[i + k] - tr;
        im[i + k + half] = im[i + k] - ti;
        re[i + k] += tr;
        im[i + k] += ti;
      }
    }
  }

  const bins = n >> 1;
  const db = new Float32Array(bins);
  for (let k = 0; k < bins; k++) {
    const mag = Math.sqrt(re[k] * re[k] + im[k] * im[k]) / (n * 0.25);
    db[k] = mag > 1e-6 ? 20 * Math.log10(mag) : -120;
  }
  return db;
}

describe('pitchMath (YIN + Polyphonic Chord Matcher)', () => {
  it('detects guitar open strings and high notes via YIN within < 5 cents and zero octave errors', () => {
    const sampleRate = 48000;
    const testMidis = [40, 45, 50, 55, 59, 64, 76]; // E2, A2, D3, G3, B3, E4, E5

    for (const targetMidi of testMidis) {
      const targetFreq = midiToFreq(targetMidi);
      const wave = generateGuitarWave([targetFreq], sampleRate, 2048, false);
      const res = detectPitchYin(wave, sampleRate);
      expect(res).not.toBeNull();
      const detectedMidiFloat = freqToMidiFloat(res!.freq);
      const centsError = Math.abs((detectedMidiFloat - targetMidi) * 100);
      expect(res!.midi).toBe(targetMidi);
      expect(centsError).toBeLessThan(5);
    }
  });

  it('matches clean and distorted guitar chords and rejects unrelated chords', () => {
    const sampleRate = 48000;
    const fftSize = 8192;

    // Acorde Em aberto: E2(40), B2(47), E3(52), G3(55), B3(59), E4(64)
    const emMidis = [40, 47, 52, 55, 59, 64];
    const emWave = generateGuitarWave(emMidis.map(midiToFreq), sampleRate, fftSize, false);
    const emProfile = computeHarmonicProfile(computeFftDb(emWave), sampleRate, fftSize, 'mic-clean');

    const emHit = matchChord(emMidis, emProfile.noteEnergies, emProfile.chroma, emProfile.noiseFloorLinear, 'mic-clean');
    expect(emHit.matched).toBe(true);

    // Rejeita acorde totalmente diferente (F#m = F#2 42, C#3 49, A3 57)
    const fSharpMinor = [42, 49, 54, 57, 61];
    const wrongHit = matchChord(fSharpMinor, emProfile.noteEnergies, emProfile.chroma, emProfile.noiseFloorLinear, 'mic-clean');
    expect(wrongHit.matched).toBe(false);

    // Power Chord A5 com distorção: A2(45), E3(52), A3(57)
    const a5Midis = [45, 52, 57];
    const a5DistWave = generateGuitarWave(a5Midis.map(midiToFreq), sampleRate, fftSize, true);
    const a5Profile = computeHarmonicProfile(computeFftDb(a5DistWave), sampleRate, fftSize, 'mic-distorted');

    const a5Hit = matchChord(a5Midis, a5Profile.noteEnergies, a5Profile.chroma, a5Profile.noiseFloorLinear, 'mic-distorted');
    expect(a5Hit.matched).toBe(true);
  });
});
