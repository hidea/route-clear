import { Fragment, lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { downloadGpx } from './gpx';
import { AddressSearch } from './AddressSearch';
import type { GeocodingResult } from './geocoding';
import { DEFAULT_PROFILE, type Coordinate, type RouteCandidate, type RouteProfile, type WorkerResponse } from './types';

const SATA: Coordinate = { lat: 31.001, lon: 130.659 };
const SOYA: Coordinate = { lat: 45.523, lon: 141.936 };
const MapView = lazy(() => import('./MapView').then((module) => ({ default: module.MapView })));
const formatKm = (meters: number) => `${(meters / 1000).toLocaleString('ja-JP', { maximumFractionDigits: 1 })} km`;
const formatDuration = (seconds: number) => `${Math.floor(seconds / 3600)}時間${Math.round((seconds % 3600) / 60)}分`;
const loadProfile = (): RouteProfile => {
  try {
    const saved = JSON.parse(localStorage.getItem('route-clear-profile-v2') ?? '{}') as Partial<RouteProfile>;
    return { ...DEFAULT_PROFILE, ...saved };
  } catch { return DEFAULT_PROFILE; }
};

const controls: Array<{ key: Exclude<keyof RouteProfile, 'cyclewaysAsWalking'>; label: string; unit: string; min: number; max: number; step: number }> = [
  { key: 'signalStopProbability', label: '信号停止確率（同等道路）', unit: '', min: 0, max: 1, step: 0.01 },
  { key: 'signalAverageWaitSeconds', label: '停止時の平均待ち', unit: '秒', min: 0, max: 300, step: 1 },
  { key: 'signalDecelAccelLossSeconds', label: '信号の減速・再加速', unit: '秒/回', min: 0, max: 120, step: 1 },
  { key: 'signalPassSlowdownSeconds', label: '青通過時の減速', unit: '秒/回', min: 0, max: 60, step: 1 },
  { key: 'grade2SpeedKmh', label: '未舗装 grade2 の速度', unit: 'km/h', min: 3, max: 40, step: 0.5 },
  { key: 'grade3OrWorseSpeedKmh', label: '未舗装 grade3以下の速度', unit: 'km/h', min: 3, max: 40, step: 0.5 },
  { key: 'rightTurnArriveGreenProbability', label: '右折時・青到着確率', unit: '', min: 0, max: 1, step: 0.01 },
  { key: 'rightTurnTwoStageLossSeconds', label: '青到着・二段階右折ロス', unit: '秒/回', min: 0, max: 300, step: 1 },
  { key: 'rightTurnCrosswalkSuccessProbability', label: '赤到着・横断成功確率', unit: '', min: 0, max: 1, step: 0.01 },
  { key: 'rightTurnCrosswalkSuccessLossSeconds', label: '赤到着・横断成功ロス', unit: '秒/回', min: 0, max: 300, step: 1 },
  { key: 'rightTurnCrosswalkMissLossSeconds', label: '赤到着・横断失敗ロス', unit: '秒/回', min: 0, max: 300, step: 1 },
  { key: 'uncontrolledRightTurnLossSeconds', label: '無信号・一時停止なしの右折', unit: '秒/回', min: 0, max: 120, step: 1 },
  { key: 'majorRoadCrossingLossSeconds', label: '都市部・無信号の幹線道路横断', unit: '秒/回', min: 0, max: 120, step: 1 },
  { key: 'majorRoadRightTurnAdditionalLossSeconds', label: '無信号で幹線道路へ右折する追加ロス', unit: '秒/回', min: 0, max: 120, step: 1 },
  { key: 'signalYRightBranchLossSeconds', label: '信号Y字路の右斜め分岐（安全・快適性）', unit: '秒/回', min: 0, max: 120, step: 1 },
  { key: 'signalLeftTurnLossSeconds', label: '信号左折', unit: '秒/回', min: 0, max: 120, step: 1 },
  { key: 'uncontrolledLeftTurnLossSeconds', label: '無信号・一時停止なしの左折', unit: '秒/回', min: 0, max: 120, step: 1 },
  { key: 'tJunctionTurnLossSeconds', label: 'T字路突き当たりの右左折', unit: '秒/回', min: 0, max: 120, step: 1 },
  { key: 'stopSignLossSeconds', label: '一時停止ロス', unit: '秒/回', min: 0, max: 120, step: 1 },
  { key: 'narrowUrbanLossSecondsPerKm', label: '狭い市街地', unit: '秒/km', min: 0, max: 600, step: 5 },
  { key: 'ascentLossSecondsPer100M', label: '上り（獲得標高100m）', unit: '秒/100m up', min: 0, max: 3600, step: 10 },
  { key: 'switchbackDescentLossSecondsPerKm', label: '九十九折りの下り', unit: '秒/km', min: 0, max: 1200, step: 5 },
  { key: 'ferrySpeedKmh', label: 'フェリー想定速度', unit: 'km/h', min: 5, max: 80, step: 1 },
  { key: 'ferryBoardingLossSeconds', label: 'フェリー乗降ロス', unit: '秒/回', min: 0, max: 7200, step: 60 },
  { key: 'maxFerryLegKm', label: 'フェリー1航路の上限', unit: 'km', min: 0, max: 1000, step: 5 },
  { key: 'shinkansenTravelSeconds', label: '新青森〜新函館北斗', unit: '秒', min: 1800, max: 10800, step: 60 },
  { key: 'shinkansenTransferLossSeconds', label: '新幹線・輪行乗換ロス', unit: '秒/回', min: 0, max: 10800, step: 60 },
];

export function App() {
  const [points, setPoints] = useState<Coordinate[]>([SATA, SOYA]);
  const [profile, setProfile] = useState<RouteProfile>(loadProfile);
  const [routes, setRoutes] = useState<RouteCandidate[]>([]);
  const [selected, setSelected] = useState<string>();
  const [status, setStatus] = useState('地図を連続クリックして始点、経由地点、終点を指定できます');
  const [progress, setProgress] = useState(0);
  const [running, setRunning] = useState(false);
  const [insertAt, setInsertAt] = useState<number>();
  const [confirmMessage, setConfirmMessage] = useState('');
  const [searchedLocation, setSearchedLocation] = useState<GeocodingResult>();
  const [draggedPoint, setDraggedPoint] = useState<number>();
  const [dragOverPoint, setDragOverPoint] = useState<number>();
  const mapSequenceStartedRef = useRef(false);
  const workerRef = useRef<Worker | undefined>(undefined);
  const requestRef = useRef('');
  const confirmDialogRef = useRef<HTMLDialogElement | null>(null);
  const confirmedActionRef = useRef<(() => void) | undefined>(undefined);

  useEffect(() => {
    const worker = new Worker(new URL('./route.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      if (event.data.id !== requestRef.current) return;
      if (event.data.type === 'progress') {
        setStatus(event.data.message); setProgress(event.data.progress);
      } else if (event.data.type === 'result') {
        setRoutes(event.data.routes); setSelected(event.data.routes[0]?.id); setStatus(`${event.data.routes.length}件の候補を生成しました`); setProgress(1); setRunning(false);
      } else {
        setStatus(event.data.message); setRunning(false); setProgress(0);
      }
    };
    workerRef.current = worker;
    return () => worker.terminate();
  }, []);

  useEffect(() => { localStorage.setItem('route-clear-profile-v2', JSON.stringify(profile)); }, [profile]);

  const selectedRoute = useMemo(() => routes.find((route) => route.id === selected), [routes, selected]);

  const setMapPoint = (point: Coordinate) => {
    if (running) {
      setStatus('探索中です。完了後に地点を追加してください');
      return;
    }
    setRoutes([]); setSelected(undefined);
    if (insertAt !== undefined && points.length >= 2) {
      setPoints((current) => [...current.slice(0, insertAt), point, ...current.slice(insertAt)]);
      setStatus(`区間内に経由地点を追加しました`);
      setInsertAt(undefined);
      return;
    }
    if (!mapSequenceStartedRef.current) {
      setPoints([point]);
      mapSequenceStartedRef.current = true;
      setStatus('始点を指定しました。続けて終点をクリックしてください');
      return;
    }
    setPoints((current) => [...current, point]);
    setStatus(points.length === 1
      ? '終点を指定しました。さらにクリックすると直前の終点が経由地点になります'
      : `経由地点${points.length - 1}と新しい終点を指定しました`);
  };

  const removePoint = (index: number) => {
    const next = points.filter((_, pointIndex) => pointIndex !== index);
    setPoints(next); setRoutes([]); setSelected(undefined); setInsertAt(undefined);
    mapSequenceStartedRef.current = next.length > 0;
    setStatus(next.length >= 2 ? '地点を削除しました。ルートを再探索してください' : '地点を削除しました。地図で不足している地点を指定してください');
  };

  const movePoint = (from: number, to: number) => {
    if (running || from === to || to < 0 || to >= points.length) return;
    setPoints((current) => {
      const next = [...current];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
    setRoutes([]); setSelected(undefined); setInsertAt(undefined);
    mapSequenceStartedRef.current = true;
    setStatus(`地点を${to + 1}番目へ移動しました。ルートを再探索してください`);
  };

  const moveMapPoint = (index: number, point: Coordinate) => {
    if (running) {
      setStatus('探索中は地点を移動できません');
      return;
    }
    setPoints((current) => current.map((existing, pointIndex) => pointIndex === index ? point : existing));
    setRoutes([]); setSelected(undefined); setInsertAt(undefined);
    mapSequenceStartedRef.current = true;
    setStatus(`${index === 0 ? '始点' : index === points.length - 1 ? '終点' : `経由地点${index}`}を移動しました。ルートを再探索してください`);
  };

  const reversePoints = () => {
    if (running || points.length < 2) return;
    setPoints((current) => [...current].reverse());
    setRoutes([]); setSelected(undefined); setInsertAt(undefined);
    mapSequenceStartedRef.current = true;
    setStatus('地点を逆順にしました。ルートを再探索してください');
  };

  const replacePoints = (next: Coordinate[], message: string) => {
    requestRef.current = ''; setRunning(false); setProgress(0); setRoutes([]); setSelected(undefined); setInsertAt(undefined); setPoints(next);
    mapSequenceStartedRef.current = false; setStatus(message);
  };

  const confirmAction = (message: string, action: () => void) => {
    setConfirmMessage(message); confirmedActionRef.current = action; confirmDialogRef.current?.showModal();
  };

  const search = () => {
    if (points.length < 2 || !workerRef.current) { setStatus('始点と終点を指定してください'); return; }
    const id = crypto.randomUUID();
    requestRef.current = id; setRunning(true); setProgress(0.04); setStatus('探索を開始します');
    mapSequenceStartedRef.current = true;
    workerRef.current.postMessage({ type: 'route', id, points, profile, alternatives: 1 });
  };

  return (
    <main className="app-shell">
      <header className="topbar">
        <div><span className="eyebrow">LONG DISTANCE ROUTING</span><h1>Route Clear</h1></div>
        <span className="prototype-badge">日本全国・実道路探索版</span>
      </header>

      <section className="workspace">
        <aside className="control-panel" aria-label="ルート条件">
          <div className="panel-intro">
            <p className="kicker">ストレスフリーなルート</p>
            <p>交差点、狭路、坂などのロスを加味し、実効時間でルートを探索します。</p>
          </div>

          <AddressSearch disabled={running} onSelect={(result) => {
            setSearchedLocation({ ...result, id: `${result.id}:${Date.now()}` });
            setMapPoint(result.point);
          }} />

          <form onSubmit={(event) => { event.preventDefault(); search(); }}>
            <fieldset>
              <legend>地点</legend>
              <div className="point-list">
                {points.map((point, index) => {
                  const start = index === 0;
                  const goal = points.length > 1 && index === points.length - 1;
                  const label = start ? 'START' : goal ? 'GOAL' : `VIA ${index}`;
                  const marker = start ? 'S' : goal ? 'G' : index;
                  return <Fragment key={`${point.lat}:${point.lon}:${index}`}>
                    <div
                      className={`point-row point-draggable${draggedPoint === index ? ' dragging' : ''}${dragOverPoint === index ? ' drag-over' : ''}`}
                      onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDragOverPoint(index); }}
                      onDragLeave={() => setDragOverPoint((current) => current === index ? undefined : current)}
                      onDrop={(event) => {
                        event.preventDefault();
                        const from = draggedPoint ?? Number(event.dataTransfer.getData('text/plain'));
                        if (Number.isInteger(from)) movePoint(from, index);
                        setDraggedPoint(undefined); setDragOverPoint(undefined);
                      }}
                    >
                      <span
                        className="point-drag-handle"
                        draggable={!running}
                        aria-hidden="true"
                        title="ドラッグして並べ替え"
                        onDragStart={(event) => {
                          setDraggedPoint(index);
                          event.dataTransfer.effectAllowed = 'move';
                          event.dataTransfer.setData('text/plain', String(index));
                        }}
                        onDragEnd={() => { setDraggedPoint(undefined); setDragOverPoint(undefined); }}
                      >⠿</span>
                      <span className={`point-dot${start ? ' start' : goal ? ' goal' : ''}`}>{marker}</span>
                      <div className="point-copy"><b>{label}</b><span>{point.lat.toFixed(4)}, {point.lon.toFixed(4)}</span></div>
                      <div className="point-controls">
                        <button type="button" disabled={running || index === 0} onClick={() => movePoint(index, index - 1)} aria-label={`${label}を上へ移動`}>↑</button>
                        <button type="button" disabled={running || index === points.length - 1} onClick={() => movePoint(index, index + 1)} aria-label={`${label}を下へ移動`}>↓</button>
                        <button className="point-delete" type="button" disabled={running} onClick={() => removePoint(index)} aria-label={`${label}を削除`}>削除</button>
                      </div>
                    </div>
                    {index < points.length - 1 && <button
                      className="point-insert"
                      type="button"
                      aria-pressed={insertAt === index + 1}
                      aria-label={`${label}の次に経由地点を追加`}
                      onClick={() => {
                        const next = insertAt === index + 1 ? undefined : index + 1;
                        setInsertAt(next);
                        setStatus(next === undefined ? '経由地点の追加を終了しました' : '選択した区間に追加する地点を地図でクリックしてください');
                      }}
                    >＋</button>}
                  </Fragment>;
                })}
                {points.length === 0 && <div className="point-row point-placeholder"><span className="point-dot start">S</span><div className="point-copy"><b>START</b><span>地図で指定</span></div></div>}
                {points.length < 2 && <div className="point-row point-placeholder"><span className="point-dot goal">G</span><div className="point-copy"><b>GOAL</b><span>地図で指定</span></div></div>}
              </div>
              <p className="point-help">地図上のマーカーはドラッグして移動できます。リストはドラッグまたは矢印で並べ替えられます。</p>
              <div className="point-actions">
                <button className="text-button danger" type="button" onClick={() => confirmAction('すべての地点と探索結果をクリアしますか？', () => replacePoints([], '地点をクリアしました。地図で始点を指定してください'))}>クリア</button>
                <button className="text-button" type="button" disabled={running || points.length < 2} onClick={reversePoints}>逆順にする</button>
                <button className="text-button" type="button" onClick={() => confirmAction('現在の地点と探索結果を、佐多岬 → 宗谷岬へ置き換えますか？', () => replacePoints([SATA, SOYA], '佐多岬 → 宗谷岬へ戻しました'))}>佐多岬 → 宗谷岬に戻す</button>
              </div>
            </fieldset>

            <fieldset>
              <legend>走行条件</legend>
              <label className="number-row" htmlFor="cruise-speed"><span>基準巡航速度</span><span className="number-control"><input id="cruise-speed" name="cruiseSpeedKmh" type="number" min="5" max="60" step="0.1" required value={profile.cruiseSpeedKmh} onChange={(e) => setProfile({ ...profile, cruiseSpeedKmh: Number(e.target.value) })} /><span>km/h</span></span></label>
              <label className="checkbox-row" htmlFor="cycleways-as-walking"><input id="cycleways-as-walking" name="cyclewaysAsWalking" type="checkbox" checked={profile.cyclewaysAsWalking} onChange={(e) => setProfile({ ...profile, cyclewaysAsWalking: e.target.checked })} /><span>サイクリングロードを歩道扱い（3km/h）</span></label>
            </fieldset>

            <details className="loss-settings">
              <summary>ロス係数</summary>
              <fieldset>
                <legend className="visually-hidden">ロス係数</legend>
                <p className="field-help">ルートへ加算する実時間を直接指定します。</p>
                <div className="number-list">
                  {controls.map((control) => (
                    <label key={control.key} htmlFor={control.key} className="number-row">
                      <span>{control.label}</span>
                      <span className="number-control"><input id={control.key} name={control.key} type="number" min={control.min} max={control.max} step={control.step} required value={profile[control.key]} onChange={(e) => setProfile({ ...profile, [control.key]: Number(e.target.value) })} /><span>{control.unit}</span></span>
                    </label>
                  ))}
                </div>
                <button className="text-button" type="button" onClick={() => setProfile({ ...DEFAULT_PROFILE })}>係数をデフォルト設定に戻す</button>
              </fieldset>
            </details>

            <button className="primary-button" type="submit" disabled={running || points.length < 2}>{running ? '探索中…' : 'クリアなルートを探索'}</button>
          </form>

          <div className="status" aria-live="polite">
            <span>{status}</span>{running && <progress max="1" value={progress}>{Math.round(progress * 100)}%</progress>}
          </div>
        </aside>

        <section className="map-stage">
          <div id="address-results-host" />
          <Suspense fallback={<div className="map map-loading">地図を読み込んでいます…</div>}>
            <MapView points={points} routes={routes} selectedRouteId={selected} searchedLocation={searchedLocation} pointsDraggable={!running} onMapPoint={setMapPoint} onMovePoint={moveMapPoint} />
          </Suspense>
          {routes.length > 0 && <div className="results-panel">
            <div className="result-tabs" role="group" aria-label="ルート候補">
              {routes.map((route, index) => {
                const active = selected === route.id;
                return <button key={route.id} type="button" aria-pressed={active} onClick={() => setSelected(route.id)}><small>{active ? '✓ 選択中' : `ROUTE ${index + 1}`}</small><b>{route.name}</b></button>;
              })}
            </div>
            {selectedRoute && <div className="result-body">
              <dl className="summary-metrics">
                <div><dt>自転車距離</dt><dd>{formatKm(selectedRoute.stats.cyclingDistanceM)}</dd></div>
                <div><dt>獲得標高</dt><dd>{Math.round(selectedRoute.stats.ascentM).toLocaleString()} m</dd></div>
                <div><dt>時間</dt><dd>{formatDuration(selectedRoute.stats.durationS)}</dd></div>
                <div><dt>総距離</dt><dd>{formatKm(selectedRoute.stats.distanceM)}</dd></div>
                <div><dt>ロス</dt><dd>{formatDuration(selectedRoute.stats.lossS)}</dd></div>
              </dl>
              <details className="route-details">
                <summary><span className="details-open-label">詳細を表示</span><span className="details-close-label">詳細を閉じる</span></summary>
                <div className="details-content">
                  <dl className="metrics">
                    <div><dt>フェリー</dt><dd>{formatKm(selectedRoute.stats.ferryDistanceM)}</dd></div>
                    <div><dt>新幹線</dt><dd>{formatKm(selectedRoute.stats.trainDistanceM)}</dd></div>
                    <div><dt>信号</dt><dd>{selectedRoute.stats.signals}</dd></div>
                    <div><dt>信号右折</dt><dd>{selectedRoute.stats.signalRightTurns}</dd></div>
                    <div><dt>無信号右折</dt><dd>{selectedRoute.stats.uncontrolledRightTurns}</dd></div>
                    <div><dt>左折</dt><dd>{selectedRoute.stats.uncontrolledLeftTurns}</dd></div>
                    <div><dt>一時停止</dt><dd>{selectedRoute.stats.stopSigns}</dd></div>
                    <div><dt>上り区間</dt><dd>{formatKm(selectedRoute.stats.steepClimbM)}</dd></div>
                    <div><dt>狭路</dt><dd>{formatKm(selectedRoute.stats.narrowUrbanM)}</dd></div>
                    <div><dt>九十九折り下り</dt><dd>{formatKm(selectedRoute.stats.switchbackDescentM)}</dd></div>
                  </dl>
                  <dl className="loss-metrics">
                    <div><dt>信号ロス</dt><dd>{formatDuration(selectedRoute.stats.losses.signals ?? 0)}</dd></div>
                    <div><dt>右折ロス</dt><dd>{formatDuration(selectedRoute.stats.losses.rightTurns ?? 0)}</dd></div>
                    <div><dt>無信号右左折ロス</dt><dd>{formatDuration(selectedRoute.stats.losses.uncontrolledTurns ?? 0)}</dd></div>
                    <div><dt>一時停止ロス</dt><dd>{formatDuration(selectedRoute.stats.losses.stopSigns ?? 0)}</dd></div>
                    <div><dt>狭路ロス</dt><dd>{formatDuration(selectedRoute.stats.losses.narrowUrban ?? 0)}</dd></div>
                    <div><dt>上りロス</dt><dd>{formatDuration(selectedRoute.stats.losses.steepClimb ?? 0)}</dd></div>
                    <div><dt>九十九折りロス</dt><dd>{formatDuration(selectedRoute.stats.losses.switchbacks ?? 0)}</dd></div>
                    <div><dt>フェリーロス</dt><dd>{formatDuration(selectedRoute.stats.losses.ferries ?? 0)}</dd></div>
                    <div><dt>新幹線乗換ロス</dt><dd>{formatDuration(selectedRoute.stats.losses.shinkansen ?? 0)}</dd></div>
                  </dl>
                  <button className="download-button" onClick={() => downloadGpx(selectedRoute, points)}>GPXをダウンロード</button>
                </div>
              </details>
            </div>}
          </div>}
        </section>
      </section>
      <dialog className="confirm-dialog" ref={confirmDialogRef} aria-labelledby="confirm-title" onClose={() => {
        if (confirmDialogRef.current?.returnValue === 'confirm') confirmedActionRef.current?.();
        confirmedActionRef.current = undefined;
      }}>
        <form method="dialog">
          <h2 id="confirm-title">地点を変更しますか？</h2>
          <p>{confirmMessage}</p>
          <div className="confirm-actions">
            <button value="cancel">キャンセル</button>
            <button className="confirm-primary" value="confirm">実行する</button>
          </div>
        </form>
      </dialog>
    </main>
  );
}
