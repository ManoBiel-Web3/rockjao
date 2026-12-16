export interface BackingTrackStatus {
  loaded: boolean;
  fileName: string;
  durationSec: number;
  offsetMs: number;
  volume: number;
}

export class BackingTrackPlayer {
  private audio: HTMLAudioElement | null = null;
  private objectUrl: string | null = null;
  private gainNode: GainNode | null = null;
  private sourceNode: MediaElementAudioSourceNode | null = null;

  private fileName = '';
  private offsetMs = 0;
  private volume = 0.65;
  private speed = 1.0;

  async loadFile(file: File, ctx: AudioContext): Promise<BackingTrackStatus> {
    this.clear();

    const url = URL.createObjectURL(file);
    const audio = new Audio(url);
    audio.preload = 'auto';
    this.applyPreservePitch(audio);

    await new Promise<void>((resolve, reject) => {
      const onLoaded = () => {
        cleanup();
        resolve();
      };
      const onErr = () => {
        cleanup();
        reject(new Error('Não foi possível decodificar o arquivo de áudio.'));
      };
      const cleanup = () => {
        audio.removeEventListener('loadedmetadata', onLoaded);
        audio.removeEventListener('error', onErr);
      };
      audio.addEventListener('loadedmetadata', onLoaded);
      audio.addEventListener('error', onErr);
    });

    this.sourceNode = ctx.createMediaElementSource(audio);
    this.gainNode = ctx.createGain();
    this.gainNode.gain.value = this.volume;
    this.sourceNode.connect(this.gainNode);
    this.gainNode.connect(ctx.destination);

    this.audio = audio;
    this.objectUrl = url;
    this.fileName = file.name;
    this.setSpeed(this.speed);

    return this.getStatus();
  }

  private applyPreservePitch(audio: HTMLAudioElement): void {
    const ext = audio as HTMLAudioElement & {
      preservesPitch?: boolean;
      mozPreservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
    };
    ext.preservesPitch = true;
    ext.mozPreservesPitch = true;
    ext.webkitPreservesPitch = true;
  }

  getStatus(): BackingTrackStatus {
    return {
      loaded: this.audio !== null,
      fileName: this.fileName,
      durationSec: this.audio?.duration && Number.isFinite(this.audio.duration) ? this.audio.duration : 0,
      offsetMs: this.offsetMs,
      volume: this.volume,
    };
  }

  setOffsetMs(offsetMs: number): void {
    this.offsetMs = offsetMs;
  }

  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    if (this.gainNode) {
      this.gainNode.gain.value = this.volume;
    }
  }

  setSpeed(speed: number): void {
    this.speed = Math.max(0.25, Math.min(1.5, speed));
    if (this.audio) {
      this.audio.playbackRate = this.speed;
      this.applyPreservePitch(this.audio);
    }
  }

  seek(songTimeSec: number): void {
    if (!this.audio) return;
    const target = Math.max(0, songTimeSec + this.offsetMs / 1000);
    if (Math.abs(this.audio.currentTime - target) > 0.08) {
      this.audio.currentTime = Math.min(this.audio.duration || target, target);
    }
  }

  play(songTimeSec: number): void {
    if (!this.audio) return;
    const target = songTimeSec + this.offsetMs / 1000;
    if (target < 0) {
      if (!this.audio.paused) this.audio.pause();
      this.audio.currentTime = 0;
      return;
    }
    this.seek(songTimeSec);
    if (this.audio.paused) {
      void this.audio.play().catch(() => {});
    }
  }

  syncPlaying(songTimeSec: number): void {
    if (!this.audio) return;
    const target = songTimeSec + this.offsetMs / 1000;
    if (target < 0) {
      if (!this.audio.paused) this.audio.pause();
      return;
    }
    if (this.audio.paused) {
      this.audio.currentTime = Math.min(this.audio.duration || target, target);
      void this.audio.play().catch(() => {});
      return;
    }
    // Corrige deriva maior que 120ms
    if (Math.abs(this.audio.currentTime - target) > 0.12) {
      this.audio.currentTime = Math.min(this.audio.duration || target, target);
    }
  }

  pause(): void {
    if (this.audio && !this.audio.paused) {
      this.audio.pause();
    }
  }

  clear(): void {
    this.pause();
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.gainNode) {
      this.gainNode.disconnect();
      this.gainNode = null;
    }
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
    this.audio = null;
    this.fileName = '';
  }
}
