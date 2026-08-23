import { afterEach, describe, expect, it, vi } from 'vitest';
import { searchJapaneseAddress } from './geocoding';

describe('searchJapaneseAddress', () => {
  afterEach(() => vi.restoreAllMocks());

  it('日本国内・日本語指定で検索し、座標と境界を変換する', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify([{
      place_id: 123,
      display_name: '東京都庁, 西新宿二丁目, 新宿区, 東京都, 日本',
      lat: '35.6896342',
      lon: '139.6921007',
      boundingbox: ['35.688', '35.691', '139.690', '139.694'],
    }])));

    await expect(searchJapaneseAddress('東京都庁')).resolves.toEqual([{
      id: '123',
      label: '東京都庁, 西新宿二丁目, 新宿区, 東京都, 日本',
      point: { lat: 35.6896342, lon: 139.6921007 },
      bounds: [[139.69, 35.688], [139.694, 35.691]],
    }]);
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.searchParams.get('countrycodes')).toBe('jp');
    expect(url.searchParams.get('accept-language')).toBe('ja');
  });

  it('空白だけなら通信せず空配列を返す', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    await expect(searchJapaneseAddress('   ')).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
