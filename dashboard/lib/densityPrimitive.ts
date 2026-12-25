import type { IChartApi, ISeriesApi, ISeriesPrimitive, ISeriesPrimitivePaneRenderer, SeriesAttachedParameter, Time } from 'lightweight-charts';
import { optionsPdf } from '../../src/options/distribution';
import { intervalProbability, type OverlayContract } from '../../src/intelligence/overlay';

type Plot = NonNullable<OverlayContract['plot']>;
export class DensityPrimitive implements ISeriesPrimitive<Time> {
  private chart?: IChartApi;
  private series?: ISeriesApi<'Candlestick'>;
  private requestUpdate?: () => void;
  private lastDomain = '';
  constructor(private plot: Plot, private interval: [number, number],
    private onDomain: (mass: number) => void) {}
  attached({ chart, series, requestUpdate }: SeriesAttachedParameter<Time>) {
    this.chart = chart; this.series = series as ISeriesApi<'Candlestick'>; this.requestUpdate = requestUpdate;
  }
  detached() { this.chart = undefined; this.series = undefined; this.requestUpdate = undefined; }
  setInterval(interval: [number, number]) { this.interval = interval; this.requestUpdate?.(); }
  paneViews() { return [{ zOrder: () => 'top' as const, renderer: () => ({ draw: this.draw }) }]; }
  private draw: ISeriesPrimitivePaneRenderer['draw'] = (target) => {
    const series = this.series;
    if (!series) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize: { width, height } }) => {
      const top = series.coordinateToPrice(0), bottom = series.coordinateToPrice(height);
      if (top === null || bottom === null) return;
      const low = Math.max(this.plot.domain.low, Math.min(top, bottom));
      const high = Math.min(this.plot.domain.high, Math.max(top, bottom));
      const mass = high > low ? intervalProbability(low, high, this.plot.components) : 0;
      const key = mass.toFixed(6);
      if (key !== this.lastDomain) { this.lastDomain = key; queueMicrotask(() => { if (this.series) this.onDomain(mass); }); }
      const maxPdf = Math.max(...this.plot.points.map((point) => point.density));
      const right = width - 8, lane = Math.min(160, width * 0.3);
      ctx.save(); ctx.beginPath(); ctx.rect(0, 0, width, height); ctx.clip();
      const y1 = series.priceToCoordinate(this.interval[0]), y2 = series.priceToCoordinate(this.interval[1]);
      if (y1 !== null && y2 !== null) {
        ctx.fillStyle = 'rgba(99,179,237,.10)';
        ctx.fillRect(0, Math.min(y1, y2), width, Math.abs(y1 - y2));
      }
      ctx.beginPath();
      let started = false, lastY = 0;
      for (let y = 0; y <= height; y += 2) {
        const price = series.coordinateToPrice(y);
        if (price === null || price < this.plot.domain.low || price > this.plot.domain.high) continue;
        const x = right - Math.min(1, optionsPdf(price, this.plot.components) / maxPdf) * lane;
        if (!started) { ctx.moveTo(right, y); started = true; }
        ctx.lineTo(x, y); lastY = y;
      }
      if (started) {
        ctx.lineTo(right, lastY); ctx.closePath();
        ctx.fillStyle = 'rgba(168,216,255,.20)'; ctx.fill();
        ctx.strokeStyle = '#a8d8ff'; ctx.lineWidth = 1.5; ctx.stroke();
      }
      ctx.restore();
    });
  };
}
