import type { RiffRepeaterConfig, TabChart } from '../core/types';

export class RiffRepeater {
  private config: RiffRepeaterConfig = {
    enabled: false,
    startMeasure: 0,
    endMeasure: 3,
    speed: 1.0,
    waitMode: false,
    autoLevelUp: false,
  };

  getConfig(): RiffRepeaterConfig {
    return { ...this.config };
  }

  update(partial: Partial<RiffRepeaterConfig>, chart?: TabChart | null): RiffRepeaterConfig {
    this.config = { ...this.config, ...partial };
    this.config.speed = Math.max(0.25, Math.min(1.0, Number(this.config.speed.toFixed(2))));
    if (chart) {
      this.syncToChart(chart);
    }
    return this.getConfig();
  }

  syncToChart(chart: TabChart): void {
    const maxIdx = Math.max(0, chart.measures.length - 1);
    this.config.startMeasure = Math.max(0, Math.min(maxIdx, this.config.startMeasure));
    this.config.endMeasure = Math.max(
      this.config.startMeasure,
      Math.min(maxIdx, this.config.endMeasure)
    );
  }

  getLoopBounds(chart: TabChart): { startTimeSec: number; endTimeSec: number } {
    this.syncToChart(chart);
    const startM = chart.measures[this.config.startMeasure];
    const endM = chart.measures[this.config.endMeasure];
    return {
      startTimeSec: startM ? startM.startTimeSec : 0,
      endTimeSec: endM ? endM.endTimeSec : chart.durationSec,
    };
  }

  /**
   * Se autoLevelUp estiver ativo e a precisão do loop for >= 90%, acelera +5%.
   */
  evaluateLoopPass(loopAccuracy: number): { leveledUp: boolean; newSpeed: number } {
    if (!this.config.autoLevelUp || loopAccuracy < 90 || this.config.speed >= 1.0) {
      return { leveledUp: false, newSpeed: this.config.speed };
    }
    const next = Math.min(1.0, Number((this.config.speed + 0.05).toFixed(2)));
    this.config.speed = next;
    return { leveledUp: true, newSpeed: next };
  }
}
