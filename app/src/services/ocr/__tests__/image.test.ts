import { describe, expect, it } from 'vitest';
import { nextQuality, nextScale, QUALITY_STEPS, SCALE_STEP } from '../image';

describe('nextQuality', () => {
  it('从 0.9 逐步降档', () => {
    let q: number | null = 0.9;
    const seen: number[] = [];
    while (q !== null) {
      q = nextQuality(q);
      if (q !== null) seen.push(q);
    }
    expect(seen).toEqual([...QUALITY_STEPS]);
  });

  it('用尽质量档后返回 null', () => {
    expect(nextQuality(0.5)).toBeNull();
  });

  it('非序列值也能找到下一档', () => {
    expect(nextQuality(0.88)).toBe(0.85);
  });
});

describe('nextScale', () => {
  it('按比例逐步缩小', () => {
    expect(nextScale(1, 3000, 2000)).toBeCloseTo(SCALE_STEP);
    expect(nextScale(0.85, 3000, 2000)).toBeCloseTo(SCALE_STEP * SCALE_STEP);
  });

  it('最小边缩到 480 以下返回 null', () => {
    // 1000×600：0.85 → 510；再缩 → 433 < 480 → null
    expect(nextScale(0.85, 1000, 600)).toBeNull();
    expect(nextScale(1, 1000, 600)).not.toBeNull();
  });
});
