import type { AudioInputEngine } from '../audio/audioInputEngine';
import type { BackingTrackPlayer } from '../audio/backingTrackPlayer';
import { TUNING_PRESETS } from '../core/musicTheory';
import type { TabChart } from '../core/types';
import {
  importAlphaTabTrack,
  inspectAlphaTabFile,
  type AlphaTabFileSummary,
} from '../parsers/alphaTabImporter';
import { parseAsciiTab } from '../parsers/asciiTabParser';
import {
  importMidiTrack,
  inspectMidiFile,
  type MidiFileSummary,
} from '../parsers/midiImporter';
import { exportChartToAscii } from '../parsers/tabExporter';
import { deleteUserSong, listAllSongs, saveUserSong } from '../storage/songLibrary';

export interface LibraryViewDeps {
  getSelectedSongId: () => string;
  onSelectSong: (chart: TabChart, autoPlay: boolean) => void;
  onEditSong: (chart: TabChart) => void;
  backingPlayer: BackingTrackPlayer;
  audioInput: AudioInputEngine;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

const SAMPLE_ASCII_PLACEHOLDER = `e|----------------|----------------|
B|----------------|----------------|
G|----------------|----------------|
D|----2---5---2---|----------------|
A|2---2---5---2---|2---5-4-2-------|
E|0---------------|0---------3-2-0-|`;

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class LibraryView {
  private root: HTMLElement;
  private deps: LibraryViewDeps;
  private searchQuery = '';

  private pendingBinaryBytes: Uint8Array | null = null;
  private pendingBinaryKind: 'guitarpro' | 'musicxml' | 'midi' | null = null;
  private pendingAlphaSummary: AlphaTabFileSummary | null = null;
  private pendingMidiSummary: MidiFileSummary | null = null;

  constructor(container: HTMLElement, deps: LibraryViewDeps) {
    this.root = container;
    this.deps = deps;
    this.renderDom();
  }

  private renderDom(): void {
    const backing = this.deps.backingPlayer.getStatus();

    this.root.innerHTML = `
      <div class="view-scroll">
        <div class="library-grid">
          <div class="stack-v">
            <div class="panel">
              <div class="panel-header">
                <h2 class="panel-title">Biblioteca de Tablaturas</h2>
                <input id="input-song-search" class="input" type="search" placeholder="Buscar música ou artista..." style="width:220px" value="${escapeHtml(this.searchQuery)}" />
              </div>
              <div id="song-list" class="song-list"></div>
            </div>

            <div class="panel">
              <div class="panel-header">
                <h2 class="panel-title">Backing Track (MP3 / WAV / OGG)</h2>
                <span class="tag">${backing.loaded ? escapeHtml(backing.fileName) : 'Nenhum áudio carregado'}</span>
              </div>
              <p class="muted" style="margin:0 0 12px">
                Sincronize um áudio MP3 ou WAV com a tablatura atual. A afinação é preservada mesmo desacelerando no Riff Repeater.
              </p>
              <div class="form-row">
                <div class="field">
                  <label for="input-backing-file">Arquivo de áudio</label>
                  <input id="input-backing-file" class="input" type="file" accept="audio/*" />
                </div>
                <div class="field">
                  <label for="input-backing-offset">Atraso / Offset (ms)</label>
                  <input id="input-backing-offset" class="input mono" type="number" step="25" value="${backing.offsetMs}" />
                </div>
              </div>
              ${
                backing.loaded
                  ? `<div style="margin-top:10px"><button id="btn-clear-backing" class="btn btn-sm btn-danger" type="button">Remover Backing Track</button></div>`
                  : ''
              }
            </div>
          </div>

          <div class="stack-v">
            <div class="panel">
              <div class="panel-header">
                <h2 class="panel-title">Colar Tablatura ASCII (Cifra Club / UG)</h2>
                <button id="btn-fill-sample-ascii" class="btn btn-sm" type="button">Exemplo</button>
              </div>
              <div class="form-row" style="margin-bottom:10px">
                <div class="field">
                  <label for="input-ascii-title">Título</label>
                  <input id="input-ascii-title" class="input" type="text" placeholder="Ex: Minha Música" />
                </div>
                <div class="field">
                  <label for="input-ascii-bpm">BPM</label>
                  <input id="input-ascii-bpm" class="input mono" type="number" min="40" max="260" value="110" />
                </div>
                <div class="field">
                  <label for="select-ascii-tuning">Afinação</label>
                  <select id="select-ascii-tuning" class="select">
                    ${TUNING_PRESETS.map((p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join('')}
                  </select>
                </div>
              </div>
              <div class="field">
                <label for="input-ascii-tab">Cole os blocos de 6 cordas (e| B| G| D| A| E|)</label>
                <textarea id="input-ascii-tab" class="textarea" rows="8" placeholder="${escapeHtml(SAMPLE_ASCII_PLACEHOLDER)}"></textarea>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;margin-top:10px;gap:10px;flex-wrap:wrap">
                <span id="ascii-preview-info" class="muted">Aguardando tablatura...</span>
                <button id="btn-import-ascii" class="btn btn-primary" type="button">Importar e Tocar</button>
              </div>
            </div>

            <div class="panel">
              <div class="panel-header">
                <h2 class="panel-title">Importar Guitar Pro, MusicXML ou MIDI</h2>
                <span class="tag is-amber">.gp3 .gp4 .gp5 .gpx .gp .xml .mxl .mid</span>
              </div>
              <div id="file-dropzone" class="dropzone">
                <p style="margin:0 0 8px;font-weight:600">Arraste o arquivo aqui ou selecione do computador</p>
                <p class="muted" style="margin:0 0 12px">Leitura 100% local no navegador — nenhum arquivo é enviado para servidores.</p>
                <input id="input-tab-file" type="file" accept=".gp,.gp3,.gp4,.gp5,.gpx,.xml,.musicxml,.mxl,.mid,.midi" style="display:none" />
                <button id="btn-choose-tab-file" class="btn" type="button">Escolher Arquivo...</button>
              </div>
              <div id="track-picker-container" style="margin-top:12px"></div>
            </div>
          </div>
        </div>
      </div>
    `;

    this.renderSongList();
    this.bindEvents();
  }

  private renderSongList(): void {
    const listEl = this.root.querySelector('#song-list');
    if (!listEl) return;

    const selectedId = this.deps.getSelectedSongId();
    const q = this.searchQuery.trim().toLowerCase();
    const songs = listAllSongs().filter((s) => {
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        s.artist.toLowerCase().includes(q) ||
        s.tuningName.toLowerCase().includes(q)
      );
    });

    if (songs.length === 0) {
      listEl.innerHTML = `<div class="muted">Nenhuma música encontrada para "${escapeHtml(this.searchQuery)}".</div>`;
      return;
    }

    listEl.innerHTML = songs
      .map((song) => {
        const isSelected = song.id === selectedId;
        const isBuiltin = song.sourceFormat === 'builtin';
        return `
          <div class="song-item ${isSelected ? 'is-selected' : ''}" data-song-id="${escapeHtml(song.id)}">
            <div class="song-item-info">
              <div class="song-item-title">${escapeHtml(song.title)}</div>
              <div class="song-item-meta">
                <span>${escapeHtml(song.artist)}</span>
                <span class="tag">${Math.round(song.bpm)} BPM</span>
                <span class="tag">${escapeHtml(song.tuningName)}</span>
                <span class="tag">${song.events.length} notas/acordes</span>
              </div>
            </div>
            <div class="deck-group">
              <button class="btn btn-sm btn-primary" data-action="play" data-id="${escapeHtml(song.id)}" type="button">Tocar</button>
              <button class="btn btn-sm" data-action="edit" data-id="${escapeHtml(song.id)}" type="button">Editar</button>
              <button class="btn btn-sm" data-action="export" data-id="${escapeHtml(song.id)}" type="button">ASCII</button>
              ${
                !isBuiltin
                  ? `<button class="btn btn-sm btn-danger" data-action="delete" data-id="${escapeHtml(song.id)}" type="button">Excluir</button>`
                  : ''
              }
            </div>
          </div>
        `;
      })
      .join('');

    listEl.querySelectorAll('button[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = (btn as HTMLElement).dataset.action;
        const id = (btn as HTMLElement).dataset.id;
        const target = listAllSongs().find((s) => s.id === id);
        if (!target) return;

        if (action === 'play') {
          this.deps.onSelectSong(target, true);
        } else if (action === 'edit') {
          this.deps.onEditSong(target);
        } else if (action === 'export') {
          const ascii = exportChartToAscii(target);
          void navigator.clipboard?.writeText(ascii).catch(() => {});
          this.deps.onToast(`Tablatura ASCII de "${target.title}" copiada!`, 'success');
        } else if (action === 'delete') {
          deleteUserSong(target.id);
          this.renderSongList();
          this.deps.onToast(`"${target.title}" removida.`);
        }
      });
    });
  }

  private bindEvents(): void {
    const searchInput = this.root.querySelector('#input-song-search') as HTMLInputElement;
    searchInput.addEventListener('input', () => {
      this.searchQuery = searchInput.value;
      this.renderSongList();
    });

    const asciiArea = this.root.querySelector('#input-ascii-tab') as HTMLTextAreaElement;
    const asciiPreview = this.root.querySelector('#ascii-preview-info')!;
    const asciiTitle = this.root.querySelector('#input-ascii-title') as HTMLInputElement;
    const asciiBpm = this.root.querySelector('#input-ascii-bpm') as HTMLInputElement;
    const asciiTuning = this.root.querySelector('#select-ascii-tuning') as HTMLSelectElement;

    const updateAsciiPreview = () => {
      const text = asciiArea.value;
      if (!text.trim()) {
        asciiPreview.textContent = 'Aguardando tablatura...';
        return;
      }
      const preset = TUNING_PRESETS.find((p) => p.id === asciiTuning.value) ?? TUNING_PRESETS[0];
      const parsed = parseAsciiTab(text, {
        title: asciiTitle.value || undefined,
        bpm: Number(asciiBpm.value) || undefined,
        tuning: preset.tuning,
        tuningName: preset.name,
      });
      const chordCount = parsed.events.filter((e) => e.isChord).length;
      asciiPreview.textContent = `${parsed.measures.length} compasso(s) • ${parsed.events.length} eventos (${chordCount} acordes)`;
    };

    asciiArea.addEventListener('input', updateAsciiPreview);
    asciiBpm.addEventListener('change', updateAsciiPreview);
    asciiTuning.addEventListener('change', updateAsciiPreview);

    this.root.querySelector('#btn-fill-sample-ascii')?.addEventListener('click', () => {
      asciiTitle.value = 'Rock na Garagem';
      asciiBpm.value = '112';
      asciiArea.value = SAMPLE_ASCII_PLACEHOLDER;
      updateAsciiPreview();
    });

    this.root.querySelector('#btn-import-ascii')?.addEventListener('click', () => {
      const text = asciiArea.value.trim();
      if (!text) {
        this.deps.onToast('Cole uma tablatura ASCII antes de importar.', 'error');
        return;
      }
      const preset = TUNING_PRESETS.find((p) => p.id === asciiTuning.value) ?? TUNING_PRESETS[0];
      const chart = parseAsciiTab(text, {
        id: `ascii-${Date.now()}`,
        title: asciiTitle.value.trim() || undefined,
        bpm: Number(asciiBpm.value) || undefined,
        tuning: preset.tuning,
        tuningName: preset.name,
      });
      if (chart.events.length === 0) {
        this.deps.onToast('Nenhuma nota reconhecida. Confira se há 6 linhas com | (e| B| G| D| A| E|).', 'error');
        return;
      }
      saveUserSong(chart);
      this.deps.onToast(`"${chart.title}" importada com ${chart.events.length} notas/acordes!`, 'success');
      this.deps.onSelectSong(chart, true);
    });

    // Arquivos GP / MusicXML / MIDI
    const fileInput = this.root.querySelector('#input-tab-file') as HTMLInputElement;
    const dropzone = this.root.querySelector('#file-dropzone')!;
    this.root.querySelector('#btn-choose-tab-file')?.addEventListener('click', () => fileInput.click());

    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) void this.handleBinaryFile(file);
    });

    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('is-dragover');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('is-dragover');
      const file = (e as DragEvent).dataTransfer?.files?.[0];
      if (file) void this.handleBinaryFile(file);
    });

    // Backing track
    const backingInput = this.root.querySelector('#input-backing-file') as HTMLInputElement;
    const offsetInput = this.root.querySelector('#input-backing-offset') as HTMLInputElement;
    backingInput.addEventListener('change', () => {
      const file = backingInput.files?.[0];
      if (!file) return;
      void this.deps.audioInput
        .ensureResumed()
        .then((ctx) => this.deps.backingPlayer.loadFile(file, ctx))
        .then((status) => {
          this.deps.onToast(`Backing track "${status.fileName}" sincronizada!`, 'success');
          this.renderDom();
        })
        .catch((err) => {
          this.deps.onToast(err instanceof Error ? err.message : 'Erro ao abrir áudio.', 'error');
        });
    });

    offsetInput.addEventListener('change', () => {
      this.deps.backingPlayer.setOffsetMs(Number(offsetInput.value) || 0);
    });

    this.root.querySelector('#btn-clear-backing')?.addEventListener('click', () => {
      this.deps.backingPlayer.clear();
      this.renderDom();
    });
  }

  private async handleBinaryFile(file: File): Promise<void> {
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      const ext = file.name.split('.').pop()?.toLowerCase() ?? '';

      if (ext === 'mid' || ext === 'midi') {
        this.pendingBinaryBytes = bytes;
        this.pendingBinaryKind = 'midi';
        this.pendingAlphaSummary = null;
        this.pendingMidiSummary = inspectMidiFile(buf);
        this.renderTrackPicker();
      } else {
        this.pendingBinaryBytes = bytes;
        this.pendingBinaryKind = ext === 'xml' || ext === 'musicxml' || ext === 'mxl' ? 'musicxml' : 'guitarpro';
        this.pendingMidiSummary = null;
        this.pendingAlphaSummary = inspectAlphaTabFile(bytes);
        this.renderTrackPicker();
      }
    } catch (err) {
      this.deps.onToast(
        `Falha ao ler ${file.name}: ${err instanceof Error ? err.message : 'formato não suportado'}`,
        'error'
      );
    }
  }

  private renderTrackPicker(): void {
    const box = this.root.querySelector('#track-picker-container');
    if (!box || !this.pendingBinaryBytes) return;

    if (this.pendingAlphaSummary) {
      const sum = this.pendingAlphaSummary;
      box.innerHTML = `
        <div class="track-picker">
          <div style="display:flex;justify-content:space-between;align-items:center">
            <strong>${escapeHtml(sum.title)} — ${escapeHtml(sum.artist)}</strong>
            <span class="tag">${sum.tracks.length} faixa(s)</span>
          </div>
          <div class="muted" style="font-size:12px">Escolha a faixa de guitarra para importar:</div>
          ${sum.tracks
            .map(
              (t) => `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
              <span>${escapeHtml(t.name)} <small class="muted">(${escapeHtml(t.tuningName)} • ${t.noteCount} notas${t.isPercussion ? ' • Bateria' : ''})</small></span>
              <button class="btn btn-sm btn-primary" data-pick-alpha="${t.index}" type="button" ${t.noteCount === 0 ? 'disabled' : ''}>Importar</button>
            </div>
          `
            )
            .join('')}
        </div>
      `;
      box.querySelectorAll('button[data-pick-alpha]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number((btn as HTMLElement).dataset.pickAlpha);
          const chart = importAlphaTabTrack(
            this.pendingBinaryBytes!,
            idx,
            this.pendingBinaryKind === 'musicxml' ? 'musicxml' : 'guitarpro'
          );
          saveUserSong(chart);
          this.deps.onToast(`Faixa importada de "${chart.title}"!`, 'success');
          this.deps.onSelectSong(chart, true);
        });
      });
      return;
    }

    if (this.pendingMidiSummary) {
      const sum = this.pendingMidiSummary;
      box.innerHTML = `
        <div class="track-picker">
          <div style="display:flex;justify-content:space-between;align-items:center">
            <strong>${escapeHtml(sum.title)} (${sum.bpm} BPM)</strong>
            <span class="tag">${sum.tracks.length} faixa(s)</span>
          </div>
          <div class="muted" style="font-size:12px">Escolha a faixa MIDI (será otimizada automaticamente para o braço da guitarra):</div>
          ${sum.tracks
            .map(
              (t) => `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
              <span>${escapeHtml(t.name)} <small class="muted">(${escapeHtml(t.instrument)} • ${t.noteCount} notas${t.isPercussion ? ' • Percussão' : ''})</small></span>
              <button class="btn btn-sm btn-primary" data-pick-midi="${t.index}" type="button" ${t.noteCount === 0 || t.isPercussion ? 'disabled' : ''}>Importar</button>
            </div>
          `
            )
            .join('')}
        </div>
      `;
      box.querySelectorAll('button[data-pick-midi]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number((btn as HTMLElement).dataset.pickMidi);
          const buf = this.pendingBinaryBytes!.buffer.slice(
            this.pendingBinaryBytes!.byteOffset,
            this.pendingBinaryBytes!.byteOffset + this.pendingBinaryBytes!.byteLength
          ) as ArrayBuffer;
          const chart = importMidiTrack(buf, idx);
          saveUserSong(chart);
          this.deps.onToast(`MIDI importado e mapeado no braço!`, 'success');
          this.deps.onSelectSong(chart, true);
        });
      });
    }
  }

  destroy(): void {
    // Sem recursos ativos para limpar
  }
}
