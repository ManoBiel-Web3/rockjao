import { freqToNoteInfo } from '../core/musicTheory';
import type { AudioCalibration, AudioFrame } from '../core/types';
import { computeHarmonicProfile, computeRms, detectPitchYin } from './pitchMath';

export interface AudioDeviceInfo {
  deviceId: string;
  label: string;
}

export type AudioFrameListener = (frame: AudioFrame) => void;

export class AudioInputEngine {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private gainNode: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private fallbackTimer: number | null = null;

  private calibration: AudioCalibration;
  private running = false;
  private listeners = new Set<AudioFrameListener>();
  private latestFrame: AudioFrame | null = null;

  private fftDbBuffer = new Float32Array(4096);
  private timeFallbackBuf = new Float32Array(2048);
  private lastFallbackRms = 0;
  private lastFallbackOnset = -1;

  private noiseSampleCollector: number[] | null = null;

  constructor(initialCalibration: AudioCalibration) {
    this.calibration = { ...initialCalibration };
  }

  getContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });
    }
    return this.ctx;
  }

  async ensureResumed(): Promise<AudioContext> {
    const ctx = this.getContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    return ctx;
  }

  isRunning(): boolean {
    return this.running;
  }

  getCalibration(): AudioCalibration {
    return { ...this.calibration };
  }

  getLatestFrame(): AudioFrame | null {
    return this.latestFrame;
  }

  subscribe(listener: AudioFrameListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async listAudioInputs(): Promise<AudioDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'audioinput')
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `Entrada de Áudio ${idx + 1}`,
      }));
  }

  updateCalibration(partial: Partial<AudioCalibration>): void {
    this.calibration = { ...this.calibration, ...partial };
    if (this.gainNode && this.ctx) {
      this.gainNode.gain.setTargetAtTime(this.calibration.gain, this.ctx.currentTime, 0.02);
    }
    if (this.workletNode) {
      this.workletNode.port.postMessage({
        type: 'config',
        noiseGate: this.calibration.noiseGate,
        yinThreshold: this.calibration.profile === 'mic-distorted' ? 0.22 : 0.16,
      });
    }
  }

  async start(overrideCalibration?: Partial<AudioCalibration>): Promise<void> {
    if (overrideCalibration) {
      this.calibration = { ...this.calibration, ...overrideCalibration };
    }
    if (this.running) {
      await this.stop();
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        'Seu navegador não suporta getUserMedia neste contexto (use localhost ou HTTPS).'
      );
    }

    const ctx = await this.ensureResumed();

    const audioConstraints: MediaTrackConstraints = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
    };
    if (this.calibration.deviceId) {
      audioConstraints.deviceId = { exact: this.calibration.deviceId };
    }

    this.stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
    this.sourceNode = ctx.createMediaStreamSource(this.stream);

    // Condicionamento: corta zumbido de 60Hz e chiado agudo acima de 4.2kHz
    const hpf = ctx.createBiquadFilter();
    hpf.type = 'highpass';
    hpf.frequency.value = 65;
    hpf.Q.value = 0.7;

    const lpf = ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    lpf.frequency.value = 4200;
    lpf.Q.value = 0.7;

    this.gainNode = ctx.createGain();
    this.gainNode.gain.value = this.calibration.gain;

    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 8192;
    this.analyser.smoothingTimeConstant = 0.2;
    this.fftDbBuffer = new Float32Array(this.analyser.frequencyBinCount);

    this.sourceNode.connect(hpf);
    hpf.connect(lpf);
    lpf.connect(this.gainNode);
    this.gainNode.connect(this.analyser);

    let workletLoaded = false;
    if (ctx.audioWorklet) {
      try {
        const workletUrl = new URL('./worklets/guitar-dsp-processor.js', window.location.href).href;
        await ctx.audioWorklet.addModule(workletUrl);
        this.workletNode = new AudioWorkletNode(ctx, 'guitar-dsp-processor');
        this.workletNode.port.postMessage({
          type: 'config',
          noiseGate: this.calibration.noiseGate,
          yinThreshold: this.calibration.profile === 'mic-distorted' ? 0.22 : 0.16,
        });
        this.workletNode.port.onmessage = (ev) => {
          this.handleWorkletPacket(ev.data);
        };
        this.gainNode.connect(this.workletNode);
        workletLoaded = true;
      } catch {
        workletLoaded = false;
      }
    }

    if (!workletLoaded) {
      this.startFallbackLoop();
    }

    this.running = true;
  }

  private handleWorkletPacket(pkt: {
    timestamp: number;
    rms: number;
    gateOpen: boolean;
    isOnset: boolean;
    freq: number | null;
    clarity: number;
  }): void {
    if (!this.ctx) return;

    if (this.noiseSampleCollector) {
      this.noiseSampleCollector.push(pkt.rms);
    }

    let midi: number | null = null;
    let cents = 0;
    if (pkt.freq && pkt.clarity > 0.7) {
      const info = freqToNoteInfo(pkt.freq);
      midi = info.midi;
      cents = info.cents;
    }

    let noteEnergies: Float32Array | undefined;
    let chroma: Float32Array | undefined;
    let noiseFloorLinear: number | undefined;

    if (pkt.gateOpen && this.analyser) {
      this.analyser.getFloatFrequencyData(this.fftDbBuffer);
      const profile = computeHarmonicProfile(
        this.fftDbBuffer,
        this.ctx.sampleRate,
        this.analyser.fftSize,
        this.calibration.profile
      );
      noteEnergies = profile.noteEnergies;
      chroma = profile.chroma;
      noiseFloorLinear = profile.noiseFloorLinear;
    }

    const frame: AudioFrame = {
      timestamp: performance.now(),
      rms: pkt.rms,
      gateOpen: pkt.gateOpen,
      freq: pkt.freq,
      midi,
      cents,
      clarity: pkt.clarity,
      isOnset: pkt.isOnset,
      noteEnergies,
      chroma,
      noiseFloorLinear,
      source: 'mic',
    };

    this.latestFrame = frame;
    for (const listener of this.listeners) {
      listener(frame);
    }
  }

  private startFallbackLoop(): void {
    const tick = () => {
      if (!this.running || !this.analyser || !this.ctx) return;
      this.analyser.getFloatTimeDomainData(this.timeFallbackBuf);
      const rms = computeRms(this.timeFallbackBuf);
      const gateOpen = rms >= this.calibration.noiseGate;
      const now = this.ctx.currentTime;
      const isOnset =
        gateOpen &&
        now - this.lastFallbackOnset > 0.06 &&
        rms > this.lastFallbackRms * 1.45;
      if (isOnset) this.lastFallbackOnset = now;
      this.lastFallbackRms = rms;

      const yin = gateOpen
        ? detectPitchYin(this.timeFallbackBuf, this.ctx.sampleRate, {
            threshold: this.calibration.profile === 'mic-distorted' ? 0.22 : 0.16,
          })
        : null;

      this.handleWorkletPacket({
        timestamp: now,
        rms,
        gateOpen,
        isOnset,
        freq: yin ? yin.freq : null,
        clarity: yin ? yin.clarity : 0,
      });

      this.fallbackTimer = window.setTimeout(tick, 16);
    };
    this.fallbackTimer = window.setTimeout(tick, 16);
  }

  getWaveform(target: Float32Array<ArrayBuffer>): boolean {
    if (!this.analyser || !this.running) return false;
    const len = Math.min(target.length, this.analyser.fftSize);
    const tmp = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(tmp);
    target.set(tmp.subarray(0, len));
    return true;
  }

  getSpectrum(targetDb: Float32Array<ArrayBuffer>): boolean {
    if (!this.analyser || !this.running) return false;
    this.analyser.getFloatFrequencyData(this.fftDbBuffer);
    const len = Math.min(targetDb.length, this.fftDbBuffer.length);
    targetDb.set(this.fftDbBuffer.subarray(0, len));
    return true;
  }

  async measureNoiseFloor(durationMs = 2000): Promise<{
    noiseFloorRms: number;
    recommendedGate: number;
  }> {
    if (!this.running) {
      throw new Error('Ative o microfone antes de medir o ruído ambiente.');
    }
    this.noiseSampleCollector = [];
    await new Promise((resolve) => window.setTimeout(resolve, durationMs));
    const samples = this.noiseSampleCollector;
    this.noiseSampleCollector = null;

    if (!samples || samples.length === 0) {
      return { noiseFloorRms: 0.005, recommendedGate: 0.015 };
    }
    const sorted = [...samples].sort((a, b) => a - b);
    const p85 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.85))];
    const recommendedGate = Math.max(0.008, Math.min(0.15, Number((p85 * 2.4).toFixed(4))));
    return { noiseFloorRms: p85, recommendedGate };
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.fallbackTimer !== null) {
      window.clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }
    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    if (this.gainNode) {
      this.gainNode.disconnect();
      this.gainNode = null;
    }
    if (this.analyser) {
      this.analyser.disconnect();
      this.analyser = null;
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    this.latestFrame = null;
  }
}
