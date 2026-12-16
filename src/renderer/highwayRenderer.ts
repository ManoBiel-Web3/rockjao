import { STRING_COLORS, STRING_SHORT_LABELS } from '../core/musicTheory';
import type { ChartEvent, GameSnapshot, TabChart, TabNote } from '../core/types';
import type { HitDetector } from '../game/hitDetector';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  color: string;
  size: number;
}

const INLAY_FRETS = new Set([3, 5, 7, 9, 12, 15, 17, 19, 21, 24]);
const VISIBLE_FRETS = 14;
const LOOKAHEAD_SEC = 2.8;

export class HighwayRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private invertStrings = true; // true = Rocksmith (E grave em cima), false = Tab (e aguda em cima)

  private cameraStartFret = 0;
  private particles: Particle[] = [];
  private spawnedFeedbackIds = new Set<string>();
  private stringFlashTimes = new Float64Array(6);
  private lastRenderMs = performance.now();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D não disponível.');
    this.ctx = ctx;
  }

  setInvertStrings(invert: boolean): void {
    this.invertStrings = invert;
  }

  getInvertStrings(): boolean {
    return this.invertStrings;
  }

  resetEffects(): void {
    this.particles = [];
    this.spawnedFeedbackIds.clear();
    this.stringFlashTimes.fill(0);
  }

  private getVisualRow(stringNum: number): number {
    // stringNum: 1 (e aguda) .. 6 (E grave)
    return this.invertStrings ? 6 - stringNum : stringNum - 1;
  }

  private resizeIfNeeded(): { width: number; height: number } {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(320, Math.floor(rect.width));
    const h = Math.max(240, Math.floor(rect.height));
    const targetW = Math.floor(w * dpr);
    const targetH = Math.floor(h * dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { width: w, height: h };
  }

  render(chart: TabChart, snap: GameSnapshot, hitDetector: HitDetector): void {
    const nowMs = performance.now();
    const dtSec = Math.min(0.05, Math.max(0.001, (nowMs - this.lastRenderMs) / 1000));
    this.lastRenderMs = nowMs;

    const { width, height } = this.resizeIfNeeded();
    const ctx = this.ctx;
    ctx.clearRect(0, 0, width, height);

    // Câmera acompanha suavemente a região ativa do braço
    const targetStartFret = Math.max(0, Math.min(24 - VISIBLE_FRETS, snap.activeAnchorFret));
    this.cameraStartFret += (targetStartFret - this.cameraStartFret) * Math.min(1, dtSec * 6.5);

    // Geometria 3D da pista
    const horizonY = height * 0.14;
    const neckTopY = height * 0.62;
    const neckBottomY = height * 0.89;
    const neckH = neckBottomY - neckTopY;
    const baseWidth = Math.min(width * 0.88, 1120);
    const horizonWidth = baseWidth * 0.42;
    const centerX = width * 0.5;

    const fretToNormX = (fretPos: number): number => {
      return (fretPos - this.cameraStartFret) / VISIBLE_FRETS;
    };

    const projectPoint = (fretPos: number, zNorm: number, stringNum?: number) => {
      // zNorm: 0 (linha de acerto) -> 1 (horizonte)
      const clampedZ = Math.max(-0.08, Math.min(1.05, zNorm));
      const p = 1 / (1 + clampedZ * 2.35);
      const pMin = 1 / 3.35;
      const u = (p - pMin) / (1 - pMin); // 1 na linha de acerto, 0 no horizonte

      const scale = 0.42 + 0.58 * u;
      const wAtZ = horizonWidth + (baseWidth - horizonWidth) * u;
      const leftAtZ = centerX - wAtZ / 2;
      const normX = fretToNormX(fretPos);
      const x = leftAtZ + normX * wAtZ;

      const floorY = horizonY + (neckTopY - horizonY) * u;
      if (stringNum === undefined) {
        return { x, y: floorY, scale, u, wAtZ, leftAtZ };
      }
      const row = this.getVisualRow(stringNum);
      const rowFrac = row / 5;
      const yAtHit = neckTopY + rowFrac * neckH;
      const yAtHor = horizonY + rowFrac * (neckH * 0.28);
      const y = yAtHor + (yAtHit - yAtHor) * u;
      return { x, y, scale, u, wAtZ, leftAtZ };
    };

    // 1. Pista 3D em perspectiva (chão da highway)
    const pLeftHor = centerX - horizonWidth / 2;
    const pRightHor = centerX + horizonWidth / 2;
    const pLeftHit = centerX - baseWidth / 2;
    const pRightHit = centerX + baseWidth / 2;

    const highwayGrad = ctx.createLinearGradient(0, horizonY, 0, neckBottomY);
    highwayGrad.addColorStop(0, '#0a0d12');
    highwayGrad.addColorStop(0.65, '#131922');
    highwayGrad.addColorStop(1, '#181e28');

    ctx.beginPath();
    ctx.moveTo(pLeftHor, horizonY);
    ctx.lineTo(pRightHor, horizonY);
    ctx.lineTo(pRightHit, neckTopY);
    ctx.lineTo(pRightHit, neckBottomY);
    ctx.lineTo(pLeftHit, neckBottomY);
    ctx.lineTo(pLeftHit, neckTopY);
    ctx.closePath();
    ctx.fillStyle = highwayGrad;
    ctx.fill();

    // 2. Zona de âncora de 4 casas (posição da mão esquerda)
    const anchorFret = Math.max(1, Math.round(snap.activeAnchorFret) || 1);
    const aLeftNorm = Math.max(0, Math.min(1, fretToNormX(anchorFret - 1)));
    const aRightNorm = Math.max(0, Math.min(1, fretToNormX(anchorFret + 3)));
    if (aRightNorm > aLeftNorm) {
      ctx.beginPath();
      ctx.moveTo(pLeftHor + aLeftNorm * horizonWidth, horizonY);
      ctx.lineTo(pLeftHor + aRightNorm * horizonWidth, horizonY);
      ctx.lineTo(pLeftHit + aRightNorm * baseWidth, neckBottomY);
      ctx.lineTo(pLeftHit + aLeftNorm * baseWidth, neckBottomY);
      ctx.closePath();
      ctx.fillStyle = 'rgba(245, 158, 11, 0.06)';
      ctx.fill();
    }

    // 3. Trastes verticais e marcações (inlays)
    const startFretInt = Math.max(0, Math.floor(this.cameraStartFret));
    const endFretInt = Math.min(24, startFretInt + VISIBLE_FRETS + 1);

    for (let f = startFretInt; f <= endFretInt; f++) {
      const normX = fretToNormX(f);
      if (normX < -0.02 || normX > 1.02) continue;

      const xHor = pLeftHor + normX * horizonWidth;
      const xHit = pLeftHit + normX * baseWidth;

      ctx.beginPath();
      ctx.moveTo(xHor, horizonY);
      ctx.lineTo(xHit, neckTopY);
      ctx.lineTo(xHit, neckBottomY);
      ctx.strokeStyle = f === 0 ? 'rgba(245, 158, 11, 0.5)' : 'rgba(148, 163, 184, 0.17)';
      ctx.lineWidth = f === 0 ? 2.5 : 1.2;
      ctx.stroke();

      // Inlays de madrepérola no centro da casa (f - 0.5)
      if (f >= 1 && INLAY_FRETS.has(f)) {
        const inlayNorm = fretToNormX(f - 0.5);
        if (inlayNorm >= 0.03 && inlayNorm <= 0.97) {
          const ix = pLeftHit + inlayNorm * baseWidth;
          const iy = neckTopY + neckH * 0.5;
          ctx.fillStyle = 'rgba(226, 232, 240, 0.16)';
          if (f === 12 || f === 24) {
            ctx.beginPath();
            ctx.arc(ix, iy - neckH * 0.18, 4.5, 0, Math.PI * 2);
            ctx.arc(ix, iy + neckH * 0.18, 4.5, 0, Math.PI * 2);
            ctx.fill();
          } else {
            ctx.beginPath();
            ctx.arc(ix, iy, 5, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }

      // Número da casa no rodapé do braço
      if (f >= 1) {
        const labelNorm = fretToNormX(f - 0.5);
        if (labelNorm >= 0.02 && labelNorm <= 0.98) {
          const lx = pLeftHit + labelNorm * baseWidth;
          ctx.fillStyle =
            f >= anchorFret && f <= anchorFret + 3
              ? 'rgba(252, 211, 77, 0.95)'
              : 'rgba(148, 163, 184, 0.65)';
          ctx.font = '600 11px "JetBrains Mono", monospace';
          ctx.textAlign = 'center';
          ctx.fillText(String(f), lx, neckBottomY + 18);
        }
      }
    }

    // 4. Linhas de compasso e batida viajando pelo chão 3D
    const minVisibleTime = snap.songTimeSec - 0.15;
    const maxVisibleTime = snap.songTimeSec + LOOKAHEAD_SEC;

    for (const m of chart.measures) {
      if (m.startTimeSec >= minVisibleTime && m.startTimeSec <= maxVisibleTime) {
        const z = (m.startTimeSec - snap.songTimeSec) / LOOKAHEAD_SEC;
        const pL = projectPoint(this.cameraStartFret, z);
        const pR = projectPoint(this.cameraStartFret + VISIBLE_FRETS, z);
        ctx.beginPath();
        ctx.moveTo(pL.x, pL.y);
        ctx.lineTo(pR.x, pR.y);
        ctx.strokeStyle = 'rgba(248, 250, 252, 0.22)';
        ctx.lineWidth = Math.max(1, 2 * pL.scale);
        ctx.stroke();

        if (pL.scale > 0.45) {
          ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
          ctx.font = '600 10px "JetBrains Mono", monospace';
          ctx.textAlign = 'right';
          ctx.fillText(`#${m.index + 1}`, pL.x - 8, pL.y + 3);
        }
      }
    }

    // 5. Braço frontal (6 cordas horizontais na zona de acerto)
    ctx.fillStyle = 'rgba(11, 14, 20, 0.72)';
    ctx.fillRect(pLeftHit, neckTopY - 4, baseWidth, neckH + 8);

    // Linha vertical/frontal de impacto (z = 0)
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.42)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(pLeftHit, neckTopY - 3);
    ctx.lineTo(pRightHit, neckTopY - 3);
    ctx.stroke();

    for (let s = 1; s <= 6; s++) {
      const row = this.getVisualRow(s);
      const y = neckTopY + (row / 5) * neckH;
      const color = STRING_COLORS[s - 1];
      const flashAge = nowMs - this.stringFlashTimes[s - 1];
      const isFlashing = flashAge >= 0 && flashAge < 220;
      const vibration = isFlashing ? Math.sin(flashAge * 0.16) * (1 - flashAge / 220) * 2.5 : 0;

      ctx.beginPath();
      ctx.moveTo(pLeftHit, y + vibration);
      ctx.lineTo(pRightHit, y - vibration);
      ctx.strokeStyle = color;
      ctx.globalAlpha = isFlashing ? 1 : 0.72;
      // Cordas graves levemente mais espessas
      ctx.lineWidth = (1.3 + (s - 1) * 0.28) + (isFlashing ? 1.8 : 0);
      ctx.stroke();
      ctx.globalAlpha = 1;

      // Rótulo da corda na borda esquerda
      ctx.fillStyle = color;
      ctx.font = '700 12px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.fillText(STRING_SHORT_LABELS[s - 1], pLeftHit - 10, y + 4);
    }

    // 6. Notas e acordes futuros ordenados do fundo para frente (painter's algorithm)
    const visibleEvents = chart.events.filter((ev) => {
      const endSec = ev.timeSec + ev.durationSec;
      return endSec >= minVisibleTime && ev.timeSec <= maxVisibleTime;
    });

    for (let i = visibleEvents.length - 1; i >= 0; i--) {
      const ev = visibleEvents[i];
      const status = hitDetector.getEventStatus(ev.id);
      if (status === 'perfect' || status === 'good') {
        const activeSustain = hitDetector.getActiveSustain();
        if (!activeSustain || activeSustain.eventId !== ev.id) continue;
      }

      const z = (ev.timeSec - snap.songTimeSec) / LOOKAHEAD_SEC;
      const isWaitingTarget = snap.waitingEvent?.id === ev.id;

      if (ev.isChord) {
        this.drawChordBox(ctx, ev, z, projectPoint, fretToNormX, isWaitingTarget);
      }

      for (const note of ev.notes) {
        this.drawNoteGem(
          ctx,
          ev,
          note,
          z,
          snap.songTimeSec,
          projectPoint,
          anchorFret,
          isWaitingTarget,
          status === 'miss'
        );
      }
    }

    // 7. Processa partículas e feedback flutuante dos últimos acertos
    const feedbacks = hitDetector.getRecentFeedbacks(nowMs);
    for (const fb of feedbacks) {
      if (!this.spawnedFeedbackIds.has(fb.result.eventId)) {
        this.spawnedFeedbackIds.add(fb.result.eventId);
        if (fb.result.judgement !== 'miss') {
          for (const n of fb.event.notes) {
            this.stringFlashTimes[n.string - 1] = nowMs;
            const targetFret = n.fret > 0 ? n.fret - 0.5 : anchorFret + 1.5;
            const pt = projectPoint(targetFret, 0, n.string);
            this.spawnBurst(pt.x, pt.y, STRING_COLORS[n.string - 1]);
          }
        }
      }
    }
    this.updateAndDrawParticles(ctx, dtSec);

    // Feedback textual central (PERFEITO / BOM / ERROU)
    const latestFb = feedbacks[feedbacks.length - 1];
    if (latestFb && latestFb.ageMs < 750) {
      const alpha = 1 - latestFb.ageMs / 750;
      const label =
        latestFb.result.judgement === 'perfect'
          ? 'PERFEITO!'
          : latestFb.result.judgement === 'good'
            ? 'BOM'
            : 'ERROU';
      const color =
        latestFb.result.judgement === 'perfect'
          ? '#F59E0B'
          : latestFb.result.judgement === 'good'
            ? '#22C55E'
            : '#EF4444';

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = '700 26px "Space Grotesk", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = color;
      ctx.fillText(label, centerX, neckTopY - 22 - (latestFb.ageMs / 750) * 18);
      ctx.restore();
    }

    // 8. Banner de Wait Mode ou Contagem Regressiva
    if (snap.state === 'countdown' && snap.countdownBeat > 0) {
      ctx.save();
      ctx.fillStyle = 'rgba(11, 13, 16, 0.55)';
      ctx.beginPath();
      ctx.arc(centerX, height * 0.42, 46, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#F59E0B';
      ctx.lineWidth = 3;
      ctx.stroke();

      ctx.fillStyle = '#F8FAFC';
      ctx.font = '700 40px "Space Grotesk", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(snap.countdownBeat), centerX, height * 0.42);
      ctx.restore();
    } else if (snap.state === 'waiting' && snap.waitingEvent) {
      ctx.save();
      ctx.fillStyle = 'rgba(11, 13, 16, 0.85)';
      const boxW = 330;
      const boxH = 38;
      ctx.beginPath();
      ctx.roundRect(centerX - boxW / 2, height * 0.44 - boxH / 2, boxW, boxH, 8);
      ctx.fill();
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.75)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      const targetLabel = snap.waitingEvent.chordName
        ? `Toque o acorde ${snap.waitingEvent.chordName} para continuar`
        : 'Toque a nota destacada para continuar';
      ctx.fillStyle = '#FDE68A';
      ctx.font = '600 13px "Inter", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(targetLabel, centerX, height * 0.44);
      ctx.restore();
    }
  }

  private drawChordBox(
    ctx: CanvasRenderingContext2D,
    ev: ChartEvent,
    z: number,
    projectPoint: (fret: number, z: number, str?: number) => { x: number; y: number; scale: number },
    fretToNormX: (fret: number) => number,
    isWaitingTarget: boolean
  ): void {
    const fretted = ev.notes.filter((n) => n.fret > 0).map((n) => n.fret);
    const minFret = fretted.length > 0 ? Math.min(...fretted) : Math.max(1, Math.round(this.cameraStartFret) + 1);
    const maxFret = fretted.length > 0 ? Math.max(...fretted) : minFret + 2;

    const leftFret = Math.max(this.cameraStartFret, minFret - 1);
    const rightFret = Math.min(this.cameraStartFret + VISIBLE_FRETS, Math.max(minFret, maxFret));
    if (fretToNormX(rightFret) < 0 || fretToNormX(leftFret) > 1) return;

    const pTopLeft = projectPoint(leftFret, z, this.invertStrings ? 6 : 1);
    const pBotRight = projectPoint(rightFret, z, this.invertStrings ? 1 : 6);
    const pad = 8 * pTopLeft.scale;
    const x = Math.min(pTopLeft.x, pBotRight.x) - pad;
    const y = Math.min(pTopLeft.y, pBotRight.y) - pad;
    const w = Math.max(24 * pTopLeft.scale, Math.abs(pBotRight.x - pTopLeft.x) + pad * 2);
    const h = Math.abs(pBotRight.y - pTopLeft.y) + pad * 2;

    ctx.save();
    ctx.fillStyle = isWaitingTarget ? 'rgba(245, 158, 11, 0.16)' : 'rgba(226, 232, 240, 0.06)';
    ctx.strokeStyle = isWaitingTarget ? '#F59E0B' : 'rgba(248, 250, 252, 0.35)';
    ctx.lineWidth = isWaitingTarget ? 2.2 : 1.3;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 6 * pTopLeft.scale);
    ctx.fill();
    ctx.stroke();

    if (ev.chordName) {
      ctx.fillStyle = isWaitingTarget ? '#F59E0B' : '#F8FAFC';
      ctx.font = `700 ${Math.max(10, Math.round(13 * pTopLeft.scale))}px "Space Grotesk", sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(ev.chordName, x + w / 2, y - 6 * pTopLeft.scale);
    }
    ctx.restore();
  }

  private drawNoteGem(
    ctx: CanvasRenderingContext2D,
    ev: ChartEvent,
    note: TabNote,
    z: number,
    songTimeSec: number,
    projectPoint: (fret: number, z: number, str?: number) => { x: number; y: number; scale: number },
    anchorFret: number,
    isWaitingTarget: boolean,
    isMiss: boolean
  ): void {
    const color = STRING_COLORS[Math.max(0, Math.min(5, note.string - 1))];
    const isOpen = note.fret === 0;
    const isDead = note.fret < 0 || note.technique === 'dead';
    const fretCenter = isOpen || isDead ? anchorFret + 1.5 : note.fret - 0.5;

    const pt = projectPoint(fretCenter, z, note.string);
    const scale = pt.scale;

    // Cauda de Sustain
    if (ev.durationSec >= 0.42 && !isDead) {
      const endTime = ev.timeSec + ev.durationSec * 0.88;
      if (endTime > songTimeSec) {
        const zEnd = Math.min(1, (endTime - songTimeSec) / LOOKAHEAD_SEC);
        const zStart = Math.max(0, z);
        if (zEnd > zStart) {
          const pStart = projectPoint(fretCenter, zStart, note.string);
          const pEnd = projectPoint(fretCenter, zEnd, note.string);
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(pStart.x, pStart.y);
          ctx.lineTo(pEnd.x, pEnd.y);
          ctx.strokeStyle = color;
          ctx.globalAlpha = 0.42;
          ctx.lineWidth = isOpen ? 10 * scale : 8 * scale;
          ctx.lineCap = 'round';
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    if (z < -0.06) return;

    ctx.save();
    if (isMiss) ctx.globalAlpha = 0.35;

    // Guia vertical suave ligando a nota ao chão da pista
    const floorPt = projectPoint(fretCenter, z);
    ctx.beginPath();
    ctx.moveTo(floorPt.x, floorPt.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.strokeStyle = color;
    ctx.globalAlpha *= 0.25;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.globalAlpha = isMiss ? 0.35 : 1;

    if (isOpen) {
      // Barra horizontal larga para corda solta (casa 0)
      const pL = projectPoint(Math.max(this.cameraStartFret, anchorFret - 1), z, note.string);
      const pR = projectPoint(
        Math.min(this.cameraStartFret + VISIBLE_FRETS, anchorFret + 3),
        z,
        note.string
      );
      const barW = Math.max(54 * scale, pR.x - pL.x);
      const barH = Math.max(10, 14 * scale);
      const bx = (pL.x + pR.x) / 2 - barW / 2;
      const by = pt.y - barH / 2;

      ctx.fillStyle = isWaitingTarget ? '#F59E0B' : color;
      ctx.beginPath();
      ctx.roundRect(bx, by, barW, barH, 4 * scale);
      ctx.fill();

      ctx.strokeStyle = '#F8FAFC';
      ctx.lineWidth = isWaitingTarget ? 2.2 : 1.2;
      ctx.stroke();

      ctx.fillStyle = '#0B0D10';
      ctx.font = `700 ${Math.max(9, Math.round(11 * scale))}px "JetBrains Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('0', bx + barW / 2, pt.y + 0.5);
      ctx.restore();
      return;
    }

    // Gema 3D com número da casa
    const gemW = Math.max(18, 30 * scale);
    const gemH = Math.max(14, 22 * scale);
    const gx = pt.x - gemW / 2;
    const gy = pt.y - gemH / 2;

    ctx.fillStyle = isWaitingTarget ? '#F59E0B' : '#121720';
    ctx.beginPath();
    ctx.roundRect(gx, gy, gemW, gemH, 5 * scale);
    ctx.fill();

    ctx.strokeStyle = isWaitingTarget ? '#FDE68A' : color;
    ctx.lineWidth = (isWaitingTarget ? 3 : 2.2) * Math.max(0.7, scale);
    ctx.stroke();

    // Faixa superior colorida estilo gema
    if (!isWaitingTarget) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect(gx + 1.5, gy + 1.5, gemW - 3, Math.max(3, 4.5 * scale), 3);
      ctx.fill();
    }

    ctx.fillStyle = isWaitingTarget ? '#0B0D10' : '#F8FAFC';
    ctx.font = `700 ${Math.max(10, Math.round(13 * scale))}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(isDead ? 'X' : String(note.fret), pt.x, pt.y + 1);

    // Marcador de técnica
    const techBadge =
      note.technique === 'hammer'
        ? 'H'
        : note.technique === 'pull'
          ? 'P'
          : note.technique === 'palmMute'
            ? 'PM'
            : note.technique === 'slideUp'
              ? '↗'
              : note.technique === 'slideDown'
                ? '↘'
                : note.technique === 'bend'
                  ? '↑b'
                  : note.technique === 'vibrato'
                    ? '~'
                    : '';

    if (techBadge) {
      ctx.fillStyle = '#FDE68A';
      ctx.font = `700 ${Math.max(8, Math.round(10 * scale))}px "JetBrains Mono", monospace`;
      ctx.fillText(techBadge, pt.x + gemW * 0.55, gy + 2);
    }

    ctx.restore();
  }

  private spawnBurst(x: number, y: number, color: string): void {
    for (let i = 0; i < 12; i++) {
      const angle = (Math.PI * 2 * i) / 12 + (Math.random() - 0.5) * 0.4;
      const speed = 70 + Math.random() * 140;
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 35,
        life: 0,
        maxLife: 0.36 + Math.random() * 0.2,
        color,
        size: 2.5 + Math.random() * 2.5,
      });
    }
  }

  private updateAndDrawParticles(ctx: CanvasRenderingContext2D, dtSec: number): void {
    const alive: Particle[] = [];
    for (const p of this.particles) {
      p.life += dtSec;
      if (p.life >= p.maxLife) continue;
      p.x += p.vx * dtSec;
      p.y += p.vy * dtSec;
      p.vy += 260 * dtSec;

      const alpha = 1 - p.life / p.maxLife;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * alpha, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      alive.push(p);
    }
    this.particles = alive;
  }
}
