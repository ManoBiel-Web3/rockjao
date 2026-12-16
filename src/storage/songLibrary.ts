import type { AudioCalibration, TabChart } from '../core/types';
import { createStarterSongs } from '../data/starterSongs';

const SONGS_KEY = 'rockjao_user_songs_v1';
const CALIBRATION_KEY = 'rockjao_audio_calibration_v1';
const SELECTED_SONG_KEY = 'rockjao_selected_song_v1';

export const DEFAULT_CALIBRATION: AudioCalibration = {
  deviceId: '',
  gain: 1.4,
  noiseGate: 0.015,
  profile: 'mic-clean',
  latencyOffsetMs: 35,
};

function getStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadUserSongs(): TabChart[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(SONGS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TabChart[]) : [];
  } catch {
    return [];
  }
}

export function listAllSongs(): TabChart[] {
  const starters = createStarterSongs();
  const userSongs = loadUserSongs();
  const byId = new Map<string, TabChart>();
  for (const s of starters) byId.set(s.id, s);
  for (const u of userSongs) byId.set(u.id, u);
  return Array.from(byId.values());
}

export function saveUserSong(chart: TabChart): TabChart {
  const storage = getStorage();
  const existing = loadUserSongs();
  const cleanChart: TabChart = {
    ...chart,
    sourceFormat: chart.sourceFormat === 'builtin' ? 'editor' : chart.sourceFormat,
  };
  const next = existing.filter((s) => s.id !== cleanChart.id);
  next.unshift(cleanChart);
  if (storage) {
    try {
      storage.setItem(SONGS_KEY, JSON.stringify(next));
    } catch {
      // Ignora erro de quota cheia
    }
  }
  return cleanChart;
}

export function deleteUserSong(songId: string): void {
  const storage = getStorage();
  if (!storage) return;
  const next = loadUserSongs().filter((s) => s.id !== songId);
  try {
    storage.setItem(SONGS_KEY, JSON.stringify(next));
  } catch {
    // Ignore
  }
}

export function getSelectedSongId(): string {
  const storage = getStorage();
  const id = storage?.getItem(SELECTED_SONG_KEY);
  return id || 'builtin-riff-garagem';
}

export function setSelectedSongId(songId: string): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(SELECTED_SONG_KEY, songId);
  } catch {
    // Ignore
  }
}

export function loadCalibration(): AudioCalibration {
  const storage = getStorage();
  if (!storage) return { ...DEFAULT_CALIBRATION };
  try {
    const raw = storage.getItem(CALIBRATION_KEY);
    if (!raw) return { ...DEFAULT_CALIBRATION };
    const parsed = JSON.parse(raw) as Partial<AudioCalibration>;
    return {
      ...DEFAULT_CALIBRATION,
      ...parsed,
    };
  } catch {
    return { ...DEFAULT_CALIBRATION };
  }
}

export function saveCalibration(cal: AudioCalibration): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(CALIBRATION_KEY, JSON.stringify(cal));
  } catch {
    // Ignore
  }
}
