import { describe, expect, it } from 'vitest';
import { isOnKyushu } from './geography';

describe('isOnKyushu', () => {
  it.each([
    ['福岡', 33.590, 130.401],
    ['長崎', 32.750, 129.878],
    ['大分', 33.239, 131.609],
    ['熊本', 32.803, 130.708],
    ['宮崎', 31.911, 131.424],
    ['鹿児島', 31.596, 130.557],
  ])('%sを九州として判定する', (_name, lat, lon) => {
    expect(isOnKyushu({ lat, lon })).toBe(true);
  });

  it.each([
    ['和歌山', 34.070, 135.190],
    ['八幡浜', 33.457, 132.437],
    ['高知', 33.560, 133.531],
    ['広島', 34.396, 132.459],
  ])('%sを九州として誤判定しない', (_name, lat, lon) => {
    expect(isOnKyushu({ lat, lon })).toBe(false);
  });
});
