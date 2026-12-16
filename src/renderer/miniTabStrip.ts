import { STRING_COLORS, STRING_SHORT_LABELS } from '../core/musicTheory';
import type { TabChart } from '../core/types';
import type { HitDetector } from '../game/hitDetector';

/**
 * Faixa horizontal de tablatura tradicional sincronizada ao tempo da música.
 */
export class MiniTabStrip {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D indisponível para Mini-Tab.');
    this.ctx = ctx;
  }

  render(chart: TabChart, songTimeSec: number, hitDetector: HitDetector): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width));
    const h = Math.max(90, Math.floor(rect.height));
    if (this.canvas.width !== Math.floor(w * dpr) || this.canvas.height !== Math.floor(h * dpr)) {
      this.canvas.width = Math.floor(w * dpr);
      this.canvas.height = Math.floor(h * dpr);
    }

    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const padTop = 18;
    const padBottom = 14;
    const usableH = h - padTop - padBottom;
    const playheadX = Math.min(180, w * 0.22);
    const pxPerSec = 145;

    // Desenha as 6 linhas da tablatura tradicional (1 = e aguda em cima, 6 = E grave embaixo)
    for (let s = 1; s <= 6; s++) {
      const y = padTop + ((s - 1) / 5) * usableH;
      ctx.beginPath();
      ctx.moveTo(32, y);
      ctx.lineTo(w - 10, y);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = STRING_COLORS[s - 1];
      ctx.font = '700 11px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(STRING_SHORT_LABELS[s - 1], 16, y);
    }

    // Barras de compasso
    const minSec = songTimeSec - (playheadX - 36) / pxPerSec;
    const maxSec = songTimeSec + (w - playheadX) / pxPerSec;

    for (const m of chart.measures) {
      if (m.startTimeSec >= minSec && m.startTimeSec <= maxSec) {
        const x = playheadX + (m.startTimeSec - songTimeSec) * pxPerSec;
        ctx.beginPath();
        ctx.moveTo(x, padTop - 4);
        ctx.lineTo(x, h - padBottom + 4);
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = '#64748B';
        ctx.font = '600 10px "JetBrains Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillText(String(m.index + 1), x + 4, 9);
      }
    }

    // Playhead
    ctx.beginPath();
    ctx.moveTo(playheadX, 4);
    ctx.lineTo(playheadX, h - 4);
    ctx.strokeStyle = '#F59E0B';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Notas
    for (const ev of chart.events) {
      if (ev.timeSec < minSec || ev.timeSec > maxSec) continue;
      const x = playheadX + (ev.timeSec - songTimeSec) * pxPerSec;
      const status = hitDetector.getEventStatus(ev.id);

      for (const note of ev.notes) {
        const y = padTop + ((note.string - 1) / 5) * usableH;
        const txt = note.fret < 0 ? 'x' : String(note.fret);

        ctx.fillStyle = '#080A0D';
        ctx.fillRect(x - 9, y - 8, 18, 16);

        ctx.fillStyle =
          status === 'perfect'
            ? '#F59E0B'
            : status === 'good'
              ? '#22C55E'
              : status === 'miss'
                ? '#EF4444'
                : STRING_COLORS[note.string - 1];
        ctx.font = '700 12px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(txt, x, y);
      }
    }
  }
}
