/**
 * AudioWorkletProcessor executado em thread dedicada de áudio.
 * Calcula RMS, Noise Gate, Onset (ataque de palhetada) e pitch monofônico YIN.
 */
class GuitarDspProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.windowSize = 2048;
    this.hopSize = 256;
    this.ring = new Float32Array(this.windowSize);
    this.linearWindow = new Float32Array(this.windowSize);
    this.writeIndex = 0;
    this.samplesSinceHop = 0;
    this.filled = 0;

    this.noiseGate = 0.015;
    this.yinThreshold = 0.16;
    this.minFreq = 60;
    this.maxFreq = 1400;

    this.prevFastRms = 0;
    this.slowRms = 0;
    this.lastOnsetTime = -1;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg || msg.type !== 'config') return;
      if (typeof msg.noiseGate === 'number') this.noiseGate = msg.noiseGate;
      if (typeof msg.yinThreshold === 'number') this.yinThreshold = msg.yinThreshold;
      if (typeof msg.minFreq === 'number') this.minFreq = msg.minFreq;
      if (typeof msg.maxFreq === 'number') this.maxFreq = msg.maxFreq;
    };
  }

  detectYin(buf) {
    const halfLen = buf.length >> 1;
    const minTau = Math.max(2, Math.floor(sampleRate / this.maxFreq));
    const maxTau = Math.min(halfLen - 1, Math.ceil(sampleRate / this.minFreq));
    if (maxTau <= minTau + 2) return null;

    const yin = new Float32Array(maxTau + 1);
    yin[0] = 1;
    let runningSum = 0;

    for (let tau = 1; tau <= maxTau; tau++) {
      let diffSum = 0;
      for (let j = 0; j < halfLen; j++) {
        const d = buf[j] - buf[j + tau];
        diffSum += d * d;
      }
      runningSum += diffSum;
      yin[tau] = runningSum > 0 ? (diffSum * tau) / runningSum : 1;
    }

    let tauEst = -1;
    for (let tau = minTau; tau <= maxTau; tau++) {
      if (yin[tau] < this.yinThreshold) {
        while (tau + 1 <= maxTau && yin[tau + 1] < yin[tau]) {
          tau++;
        }
        tauEst = tau;
        break;
      }
    }

    if (tauEst === -1) return null;

    let betterTau = tauEst;
    if (tauEst > minTau && tauEst < maxTau) {
      const s0 = yin[tauEst - 1];
      const s1 = yin[tauEst];
      const s2 = yin[tauEst + 1];
      const denom = 2 * (2 * s1 - s2 - s0);
      if (Math.abs(denom) > 1e-12) {
        const shift = (s2 - s0) / denom;
        if (Math.abs(shift) <= 1) {
          betterTau += shift;
        }
      }
    }

    const freq = sampleRate / betterTau;
    if (!Number.isFinite(freq) || freq < this.minFreq || freq > this.maxFreq) return null;

    return {
      freq,
      clarity: Math.max(0, Math.min(1, 1 - yin[tauEst])),
    };
  }

  analyzeHop() {
    // Copia ring buffer para array contíguo em ordem cronológica
    const start = this.writeIndex;
    for (let i = 0; i < this.windowSize; i++) {
      this.linearWindow[i] = this.ring[(start + i) % this.windowSize];
    }

    // RMS dos últimos 512 samples para resposta rápida de ataque e gate
    const recentCount = 512;
    const recentOffset = this.windowSize - recentCount;
    let sumSq = 0;
    for (let i = recentOffset; i < this.windowSize; i++) {
      const s = this.linearWindow[i];
      sumSq += s * s;
    }
    const fastRms = Math.sqrt(sumSq / recentCount);
    const gateOpen = fastRms >= this.noiseGate;

    const deltaRms = fastRms - this.prevFastRms;
    const ratio = this.slowRms > 1e-5 ? fastRms / this.slowRms : fastRms > this.noiseGate ? 3 : 0;
    const refractoryOk = currentTime - this.lastOnsetTime >= 0.055;

    const isOnset =
      gateOpen &&
      refractoryOk &&
      ((ratio >= 1.55 && deltaRms > this.noiseGate * 0.28) ||
        (this.prevFastRms < this.noiseGate && fastRms >= this.noiseGate * 1.15));

    if (isOnset) {
      this.lastOnsetTime = currentTime;
    }

    this.prevFastRms = fastRms;
    this.slowRms = this.slowRms * 0.86 + fastRms * 0.14;

    let pitch = null;
    if (gateOpen) {
      pitch = this.detectYin(this.linearWindow);
    }

    this.port.postMessage({
      timestamp: currentTime,
      rms: fastRms,
      gateOpen,
      isOnset,
      freq: pitch ? pitch.freq : null,
      clarity: pitch ? pitch.clarity : 0,
    });
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const ch0 = input[0];
    if (!ch0) return true;

    for (let i = 0; i < ch0.length; i++) {
      this.ring[this.writeIndex] = ch0[i];
      this.writeIndex = (this.writeIndex + 1) % this.windowSize;
      if (this.filled < this.windowSize) this.filled++;
      this.samplesSinceHop++;

      if (this.samplesSinceHop >= this.hopSize && this.filled >= this.windowSize) {
        this.samplesSinceHop = 0;
        this.analyzeHop();
      }
    }

    return true;
  }
}

registerProcessor('guitar-dsp-processor', GuitarDspProcessor);
