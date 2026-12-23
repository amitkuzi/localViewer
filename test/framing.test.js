import { expect, it } from 'vitest';
import { modelFrame } from '../src/framing.js';

const dot = (a, b) => a.reduce((sum, n, i) => sum + n * b[i], 0);

it.each([0.45, 1, 1.9, 3.2])('fits wide, tall, deep and flat parts at aspect %s', aspect => {
  for (const [x, y, z] of [[237.6, 212.8, 170.1], [800, 4, 2], [1, 300, 1], [1, 1, 800], [0.02, 0, 0.01]]) {
    const { distance, direction } = modelFrame({ x, y, z }, aspect, 32);
    const [a, b, c] = direction;
    expect(dot(direction, direction)).toBeCloseTo(1);
    const h = Math.hypot(a, c);
    const right = [c / h, 0, -a / h];
    const up = [-a * b / h, h, -c * b / h];
    let extent = 0;
    for (let i = 0; i < 8; i++) {
      const vertex = [x, y, z].map((value, axis) => (i & (1 << axis) ? 0.5 : -0.5) * value);
      const depth = distance - dot(vertex, direction);
      expect(depth).toBeGreaterThan(distance / 2000);
      const halfHeight = depth * Math.tan(16 * Math.PI / 180);
      extent = Math.max(extent, Math.abs(dot(vertex, right)) / (aspect * halfHeight),
        Math.abs(dot(vertex, up)) / halfHeight);
    }
    expect(extent).toBeCloseTo(0.84);
  }
});
