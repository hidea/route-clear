import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { searchJapaneseAddress, type GeocodingResult } from './geocoding';

type Props = {
  disabled?: boolean;
  onSelect: (result: GeocodingResult) => void;
};

export function AddressSearch({ disabled, onSelect }: Props) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<GeocodingResult[]>([]);
  const [message, setMessage] = useState('');
  const [searching, setSearching] = useState(false);
  const requestRef = useRef<AbortController | null>(null);
  const resultsHost = document.getElementById('address-results-host');

  useEffect(() => () => requestRef.current?.abort(), []);

  const submit = async () => {
    const normalized = query.trim();
    if (!normalized) {
      setMessage('住所や施設名を入力してください');
      return;
    }
    requestRef.current?.abort();
    const request = new AbortController();
    requestRef.current = request;
    setSearching(true);
    setMessage('');
    setResults([]);
    try {
      const next = await searchJapaneseAddress(normalized, request.signal);
      setResults(next);
      setMessage(next.length ? `${next.length}件見つかりました` : '該当する場所が見つかりませんでした');
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      setMessage(error instanceof Error ? error.message : '住所検索に失敗しました');
    } finally {
      if (requestRef.current === request) setSearching(false);
    }
  };

  return (
    <div className="address-search">
      <form className="address-search-form" action="https://nominatim.openstreetmap.org/ui/search.html" method="get" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <label className="visually-hidden" htmlFor="address-query">住所・施設名を検索</label>
        <div className="address-search-controls">
          <input
            id="address-query"
            name="q"
            type="search"
            value={query}
            onChange={(event) => { setQuery(event.target.value); setMessage(''); }}
            placeholder="住所・施設名を検索"
            autoComplete="street-address"
            enterKeyHint="search"
            disabled={disabled}
          />
          <button type="submit" disabled={disabled || searching}>{searching ? '検索中…' : '検索'}</button>
        </div>
      </form>
      <p className="address-search-message" aria-live="polite">{message}</p>
      {results.length > 0 && resultsHost && createPortal(
        <div className="address-results-popup">
          <ul className="address-results" aria-label="住所検索結果">
            {results.map((result) => <li key={result.id}>
              <button type="button" onClick={() => { onSelect(result); setResults([]); setMessage('地点に追加しました'); }}>
                {result.label}
              </button>
            </li>)}
          </ul>
          <a className="geocoder-credit" href="https://nominatim.openstreetmap.org/" target="_blank" rel="noreferrer">検索: OpenStreetMap Nominatim</a>
        </div>,
        resultsHost,
      )}
    </div>
  );
}
