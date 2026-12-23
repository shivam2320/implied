import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DensityPrimitive } from '../lib/densityPrimitive';
import { optionsFixture } from '../../test/helpers/optionsFixture';
import { fitOptionsDistribution } from '../../src/options/distribution';
import type { OverlayContract } from '../../src/intelligence/overlay';

const fit = fitOptionsDistribution(optionsFixture())!;
const summary = fit.distribution;
const plot: NonNullable<OverlayContract['plot']> = { ...summary,
  quantiles: { p05: summary.p05, p25: summary.p25, median: summary.median, p75: summary.p75, p95: summary.p95 },
  domain: { low: summary.points[0]!.price, high: summary.points.at(-1)!.price, probability: .998, lower_tail: .001, upper_tail: .001 },
};
async function draw(log: boolean, width: number, height: number, bottom = summary.p05, top = summary.p95) {
  const project = (price: number) => log ? (Math.log(top) - Math.log(price)) / (Math.log(top) - Math.log(bottom)) * height :
    (top - price) / (top - bottom) * height;
  const price = (y: number) => log ? Math.exp(Math.log(top) - y / height * (Math.log(top) - Math.log(bottom))) :
    top - y / height * (top - bottom);
  const rects: number[][] = [], vertices: number[][] = [];
  let mass = -1;
  const primitive = new DensityPrimitive(plot, [summary.p25, summary.p75], value => { mass = value; });
  primitive.attached({ chart: {}, series: { coordinateToPrice: price, priceToCoordinate: project }, requestUpdate() {} } as any);
  const noop = () => {};
  const ctx = { save: noop, restore: noop, beginPath: noop, rect: noop, clip: noop, closePath: noop, fill: noop, stroke: noop,
    fillRect: (...args: number[]) => rects.push(args), moveTo: (...args: number[]) => vertices.push(args),
    lineTo: (...args: number[]) => vertices.push(args) };
  primitive.paneViews()[0]!.renderer().draw({ useMediaCoordinateSpace: (render: any) => render({
    context: ctx, mediaSize: { width, height },
  }) } as any);
  await Promise.resolve();
  primitive.detached();
  return { mass, rects, vertices, project };
}
test('density and selected interval stay on the candle price axis for linear/log scales and resizing', async () => {
  for (const log of [false, true]) for (const [width, height] of [[800, 400], [360, 600]]) {
    const result = await draw(log, width!, height!);
    assert.ok(Math.abs(result.mass - .9) < 1e-8);
    const band = result.rects[0]!;
    assert.ok(Math.abs(band[1]! - result.project(summary.p75)) < 1e-8);
    assert.ok(Math.abs(band[3]! - (result.project(summary.p25) - result.project(summary.p75))) < 1e-8);
    assert.ok(result.vertices.length > 100);
    assert.ok(result.vertices.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y) && x! >= 0 && x! <= width! && y! <= height!));
  }
});
test('cropping the visible price range reports actual tail loss, never normalized visible mass', async () => {
  for (const log of [false, true]) {
    const result = await draw(log, 800, 400, summary.p25, summary.p75);
    assert.ok(Math.abs(result.mass - .5) < 1e-8);
  }
});
