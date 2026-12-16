import type { AudioInputEngine } from '../audio/audioInputEngine';
import { GuitarSynth } from '../audio/guitarSynth';
import {
  beatToSeconds,
  identifyChordName,
  STRING_COLORS,
  STRING_SHORT_LABELS,
  stringFretToMidi,
  TUNING_PRESETS,
} from '../core/musicTheory';
import type { ChartEvent, NoteTechnique, TabChart, TabNote } from '../core/types';
import { exportChartToAscii } from '../parsers/tabExporter';
import { saveUserSong } from '../storage/songLibrary';

export interface TabEditorViewDeps {
  audioInput: AudioInputEngine;
  onPlayChart: (chart: TabChart) => void;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

interface CellEntry {
  fret: number;
  technique: NoteTechnique;
}

const STEPS_PER_MEASURE = 8; // colcheias (1/8) por compasso 4/4

const TECH_OPTIONS: { id: NoteTechnique; label: string; badge: string }[] = [
  { id: 'normal', label: 'Normal', badge: '' },
  { id: 'hammer', label: 'H (Hammer)', badge: 'H' },
  { id: 'pull', label: 'P (Pull-off)', badge: 'P' },
  { id: 'slideUp', label: 'Slide ↗', badge: '↗' },
  { id: 'slideDown', label: 'Slide ↘', badge: '↘' },
  { id: 'bend', label: 'Bend ↑', badge: 'b' },
  { id: 'palmMute', label: 'PM (Abafado)', badge: 'PM' },
];

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export class TabEditorView {
  private root: HTMLElement;
  private deps: TabEditorViewDeps;

  private title = 'Meu Riff no RockJão';
  private artist = 'Minha Composição';
  private bpm = 110;
  private tuningId = TUNING_PRESETS[0].id;
  private measureCount = 4;
  private grid = new Map<string, CellEntry>(); // key: `${measure}:${step}:${string1to6}`

  private selectedCell: { m: number; step: number; s: number } | null = { m: 0, step: 0, s: 6 };
  private activeTechnique: NoteTechnique = 'normal';
  private digitBuffer = '';
  private digitTimer: number | null = null;
  private boundKeyHandler = (e: KeyboardEvent) => this.handleKeyDown(e);

  constructor(container: HTMLElement, deps: TabEditorViewDeps, seedChart?: TabChart) {
    this.root = container;
    this.deps = deps;
    if (seedChart) {
      this.loadFromChart(seedChart);
    } else {
      // Semente inicial simples e musical
      this.setCell(0, 0, 6, 0);
      this.setCell(0, 2, 6, 3);
      this.setCell(0, 4, 6, 5);
      this.setCell(0, 6, 6, 3);
    }
    this.renderDom();
    window.addEventListener('keydown', this.boundKeyHandler);
  }

  loadFromChart(chart: TabChart): void {
    this.title = chart.title;
    this.artist = chart.artist;
    this.bpm = Math.round(chart.bpm);
    const preset = TUNING_PRESETS.find((p) => p.tuning.every((m, idx) => m === chart.tuning[idx]));
    this.tuningId = preset ? preset.id : TUNING_PRESETS[0].id;
    this.measureCount = Math.max(2, Math.min(16, chart.measures.length));
    this.grid.clear();

    for (const ev of chart.events) {
      const m = Math.max(0, Math.min(this.measureCount - 1, ev.measureIndex));
      const measure = chart.measures[m];
      const mStart = measure?.startBeat ?? m * 4;
      const mLen = Math.max(1, (measure?.endBeat ?? mStart + 4) - mStart);
      const rel = Math.max(0, Math.min(0.999, (ev.beat - mStart) / mLen));
      const step = Math.min(STEPS_PER_MEASURE - 1, Math.round(rel * STEPS_PER_MEASURE));
      for (const n of ev.notes) {
        this.setCell(m, step, n.string, n.fret, n.technique ?? 'normal');
      }
    }
  }

  private key(m: number, step: number, s: number): string {
    return `${m}:${step}:${s}`;
  }

  private setCell(m: number, step: number, s: number, fret: number, technique: NoteTechnique = 'normal'): void {
    this.grid.set(this.key(m, step, s), { fret, technique });
  }

  private renderDom(): void {
    this.root.innerHTML = `
      <div class="view-scroll">
        <div class="panel">
          <div class="editor-toolbar">
            <div class="form-row" style="flex:1;min-width:280px">
              <div class="field">
                <label for="editor-title">Título</label>
                <input id="editor-title" class="input" type="text" value="${escapeHtml(this.title)}" />
              </div>
              <div class="field">
                <label for="editor-bpm">BPM</label>
                <input id="editor-bpm" class="input mono" type="number" min="40" max="240" value="${this.bpm}" />
              </div>
              <div class="field">
                <label for="editor-tuning">Afinação</label>
                <select id="editor-tuning" class="select">
                  ${TUNING_PRESETS.map((p) => `<option value="${p.id}" ${p.id === this.tuningId ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}
                </select>
              </div>
            </div>

            <div class="deck-group">
              <button id="btn-editor-add-measure" class="btn btn-sm" type="button">+ Compasso</button>
              <button id="btn-editor-preview" class="btn" type="button">Ouvir Prévia</button>
              <button id="btn-editor-copy-ascii" class="btn" type="button">Copiar ASCII</button>
              <button id="btn-editor-save" class="btn" type="button">Salvar</button>
              <button id="btn-editor-play-3d" class="btn btn-primary" type="button">Tocar no RockJão 3D</button>
            </div>
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px;flex-wrap:wrap">
            <div class="tech-bar">
              <span class="muted" style="margin-right:4px">Técnica:</span>
              ${TECH_OPTIONS.map(
                (t) => `<button class="btn btn-sm btn-toggle ${this.activeTechnique === t.id ? 'is-on' : ''}" data-tech="${t.id}" type="button">${t.label}</button>`
              ).join('')}
            </div>
            <div class="muted" style="font-size:12px">
              Clique em uma célula e digite a casa (<kbd class="tag">0–24</kbd>), <kbd class="tag">X</kbd> abafada ou <kbd class="tag">Delete</kbd> para apagar.
            </div>
          </div>

          <div class="editor-grid-wrap">
            <div id="editor-measures" class="editor-measures"></div>
          </div>
        </div>
      </div>
    `;

    this.renderGrid();
    this.bindEvents();
  }

  private renderGrid(): void {
    const wrap = this.root.querySelector('#editor-measures');
    if (!wrap) return;

    let html = '';
    for (let m = 0; m < this.measureCount; m++) {
      html += `<div class="editor-measure">
        <div class="editor-measure-head">
          <span>Compasso ${m + 1}</span>
          <span>4/4</span>
        </div>`;
      for (let s = 1; s <= 6; s++) {
        html += `<div class="editor-string-row">
          <div class="editor-string-label" style="color:${STRING_COLORS[s - 1]}">${STRING_SHORT_LABELS[s - 1]}</div>`;
        for (let step = 0; step < STEPS_PER_MEASURE; step++) {
          const entry = this.grid.get(this.key(m, step, s));
          const isSel =
            this.selectedCell?.m === m &&
            this.selectedCell?.step === step &&
            this.selectedCell?.s === s;
          const techBadge = entry
            ? TECH_OPTIONS.find((t) => t.id === entry.technique)?.badge ?? ''
            : '';
          const val = entry ? (entry.fret < 0 ? 'x' : String(entry.fret)) : '·';

          html += `<button type="button" class="editor-cell ${isSel ? 'is-selected' : ''} ${entry ? 'has-note' : ''}" data-m="${m}" data-step="${step}" data-s="${s}">
            ${val}${techBadge ? `<span class="editor-cell-tech">${techBadge}</span>` : ''}
          </button>`;
        }
        html += `</div>`;
      }
      html += `</div>`;
    }
    wrap.innerHTML = html;

    wrap.querySelectorAll('.editor-cell').forEach((cell) => {
      cell.addEventListener('click', () => {
        const el = cell as HTMLElement;
        this.selectedCell = {
          m: Number(el.dataset.m),
          step: Number(el.dataset.step),
          s: Number(el.dataset.s),
        };
        this.digitBuffer = '';
        this.renderGrid();
      });
    });
  }

  private bindEvents(): void {
    const titleInput = this.root.querySelector('#editor-title') as HTMLInputElement;
    const bpmInput = this.root.querySelector('#editor-bpm') as HTMLInputElement;
    const tuningSelect = this.root.querySelector('#editor-tuning') as HTMLSelectElement;

    titleInput.addEventListener('input', () => (this.title = titleInput.value));
    bpmInput.addEventListener('change', () => (this.bpm = Math.max(40, Math.min(240, Number(bpmInput.value) || 110))));
    tuningSelect.addEventListener('change', () => (this.tuningId = tuningSelect.value));

    this.root.querySelectorAll('button[data-tech]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeTechnique = (btn as HTMLElement).dataset.tech as NoteTechnique;
        this.root.querySelectorAll('button[data-tech]').forEach((b) => {
          b.classList.toggle('is-on', b === btn);
        });
        if (this.selectedCell) {
          const existing = this.grid.get(
            this.key(this.selectedCell.m, this.selectedCell.step, this.selectedCell.s)
          );
          if (existing) {
            existing.technique = this.activeTechnique;
            this.renderGrid();
          }
        }
      });
    });

    this.root.querySelector('#btn-editor-add-measure')?.addEventListener('click', () => {
      if (this.measureCount < 16) {
        this.measureCount++;
        this.renderGrid();
      }
    });

    this.root.querySelector('#btn-editor-preview')?.addEventListener('click', () => {
      void this.playPreview();
    });

    this.root.querySelector('#btn-editor-copy-ascii')?.addEventListener('click', () => {
      const ascii = exportChartToAscii(this.buildChart());
      void navigator.clipboard?.writeText(ascii).catch(() => {});
      this.deps.onToast('Tablatura ASCII copiada para a área de transferência!', 'success');
    });

    this.root.querySelector('#btn-editor-save')?.addEventListener('click', () => {
      const chart = this.buildChart();
      if (chart.events.length === 0) {
        this.deps.onToast('Adicione pelo menos uma nota na grade antes de salvar.', 'error');
        return;
      }
      saveUserSong(chart);
      this.deps.onToast(`"${chart.title}" salva na Biblioteca!`, 'success');
    });

    this.root.querySelector('#btn-editor-play-3d')?.addEventListener('click', () => {
      const chart = this.buildChart();
      if (chart.events.length === 0) {
        this.deps.onToast('Adicione pelo menos uma nota na grade antes de tocar.', 'error');
        return;
      }
      saveUserSong(chart);
      this.deps.onPlayChart(chart);
    });
  }

  private async playPreview(): Promise<void> {
    const chart = this.buildChart();
    if (chart.events.length === 0) {
      this.deps.onToast('Nenhuma nota na grade para ouvir.', 'error');
      return;
    }
    const ctx = await this.deps.audioInput.ensureResumed();
    const synth = new GuitarSynth(ctx);
    const base = ctx.currentTime + 0.05;
    for (const ev of chart.events) {
      if (ev.isChord) synth.playChord(ev.notes, base + ev.timeSec, 0.35);
      else if (ev.notes[0]) {
        synth.playNote(ev.notes[0].midi, ev.durationSec, base + ev.timeSec, 0.35, ev.notes[0].technique);
      }
    }
  }

  private handleKeyDown(e: KeyboardEvent): void {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (!this.selectedCell) return;

    const { m, step, s } = this.selectedCell;

    if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      this.grid.delete(this.key(m, step, s));
      this.digitBuffer = '';
      this.renderGrid();
      return;
    }

    if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (step + 1 < STEPS_PER_MEASURE) this.selectedCell.step++;
      else if (m + 1 < this.measureCount) {
        this.selectedCell.m++;
        this.selectedCell.step = 0;
      }
      this.renderGrid();
      return;
    }

    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (step > 0) this.selectedCell.step--;
      else if (m > 0) {
        this.selectedCell.m--;
        this.selectedCell.step = STEPS_PER_MEASURE - 1;
      }
      this.renderGrid();
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (s > 1) this.selectedCell.s--;
      this.renderGrid();
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (s < 6) this.selectedCell.s++;
      this.renderGrid();
      return;
    }

    if (e.key.toLowerCase() === 'x') {
      e.preventDefault();
      this.setCell(m, step, s, -1, 'dead');
      this.digitBuffer = '';
      this.renderGrid();
      return;
    }

    if (e.key >= '0' && e.key <= '9') {
      e.preventDefault();
      if (this.digitTimer) window.clearTimeout(this.digitTimer);
      const nextBuf = this.digitBuffer + e.key;
      const val = Number(nextBuf);
      if (nextBuf.length <= 2 && val <= 24) {
        this.digitBuffer = nextBuf;
        this.setCell(m, step, s, val, this.activeTechnique);
      } else {
        this.digitBuffer = e.key;
        this.setCell(m, step, s, Number(e.key), this.activeTechnique);
      }
      this.digitTimer = window.setTimeout(() => {
        this.digitBuffer = '';
      }, 650);
      this.renderGrid();
    }
  }

  buildChart(): TabChart {
    const preset = TUNING_PRESETS.find((p) => p.id === this.tuningId) ?? TUNING_PRESETS[0];
    const tempoMap = [{ beat: 0, bpm: this.bpm }];
    const measures = Array.from({ length: this.measureCount }, (_, idx) => {
      const startBeat = idx * 4;
      const endBeat = startBeat + 4;
      return {
        index: idx,
        startBeat,
        endBeat,
        startTimeSec: beatToSeconds(startBeat, tempoMap, this.bpm),
        endTimeSec: beatToSeconds(endBeat, tempoMap, this.bpm),
      };
    });

    const events: ChartEvent[] = [];
    for (let m = 0; m < this.measureCount; m++) {
      for (let step = 0; step < STEPS_PER_MEASURE; step++) {
        const notes: TabNote[] = [];
        for (let s = 1; s <= 6; s++) {
          const entry = this.grid.get(this.key(m, step, s));
          if (!entry) continue;
          notes.push({
            string: s,
            fret: entry.fret,
            midi:
              entry.fret >= 0
                ? stringFretToMidi(s, entry.fret, preset.tuning)
                : preset.tuning[s - 1],
            durationSec: 60 / this.bpm / 2,
            technique: entry.technique,
          });
        }
        if (notes.length > 0) {
          const beat = m * 4 + step * 0.5;
          const timeSec = beatToSeconds(beat, tempoMap, this.bpm);
          const isChord = notes.length >= 2;
          events.push({
            id: `ed-${m}-${step}`,
            timeSec,
            beat,
            measureIndex: m,
            durationSec: 60 / this.bpm / 2,
            isChord,
            chordName: isChord
              ? identifyChordName(notes.filter((n) => n.fret >= 0).map((n) => n.midi))
              : undefined,
            notes,
          });
        }
      }
    }

    const lastMeasureEnd = measures[measures.length - 1]?.endTimeSec ?? 2;
    return {
      id: `editor-${Date.now()}`,
      title: this.title.trim() || 'Tablatura Editada',
      artist: this.artist,
      sourceFormat: 'editor',
      tuning: [...preset.tuning],
      tuningName: preset.name,
      capo: 0,
      bpm: this.bpm,
      tempoMap,
      timeSignatures: [{ measure: 0, numerator: 4, denominator: 4 }],
      measures,
      events,
      durationSec: Math.max(2, lastMeasureEnd),
    };
  }

  destroy(): void {
    window.removeEventListener('keydown', this.boundKeyHandler);
    if (this.digitTimer) window.clearTimeout(this.digitTimer);
  }
}
