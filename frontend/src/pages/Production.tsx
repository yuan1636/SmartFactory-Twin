/**
 * V2 生产分析页（/production）：真实数据集回放 + 真实遥测曲线 + 模型推算节拍（P4）。
 *
 * 分两块，口径严格分开：
 *  1. 真实数据：遥测曲线与异常标注来自 v2_device_telemetry（/api/v2/telemetry），
 *     由 /api/v2/replay 游标驱动窗口；每个图下方标注数据集名、设备、时间窗与单位口径。
 *  2. 模型推算：节拍 / 合格率 / 线速 / 瓶颈来自 /api/v2/line 的瓶颈模型（source=model），
 *     只跟当前产线配置有关，与所选真实数据集无关——卡片标题与脚注都写明"模型推算"。
 */

import { useEffect, useMemo, useState } from 'react';
import type { EChartsCoreOption } from 'echarts/core';
import { CHART_SPLIT, CHART_TEXT_MUTED, tooltipStyle } from '../charts/init';
import { ChartCard } from '../components/ChartCard';
import { ErrorState } from '../components/ErrorState';
import { MetricCard } from '../components/MetricCard';
import { toast } from '../components/Toast';
import {
  errorText,
  v2Get,
  v2Post,
  type V2DatasetInfo,
  type V2ReplayState,
  type V2TelemetryPoint,
  type V2TelemetryResponse,
} from '../services/apiV2';
import { formatClock, formatNumber, formatPercent, formatTime } from '../services/format';
import { CHART_COLORS } from '../styles/chartColors';
import type { V2LineState } from '../three/v2/lineLayout';

/** 遥测窗口长度：从回放时刻起 30 分钟（到达数据集末尾时取最后 30 分钟） */
const WINDOW_MINUTES = 30;
const WINDOW_MS = WINDOW_MINUTES * 60 * 1000;
const ANOMALY_BUCKET_MINUTES = 5;

const CHANNELS = [
  { key: 'temperature', label: '温度', color: CHART_COLORS.seriesTemp },
  { key: 'vibration', label: '振动', color: CHART_COLORS.seriesVibration },
  { key: 'current', label: '电流', color: CHART_COLORS.seriesCurrent },
] as const;

type Channel = (typeof CHANNELS)[number];

function activeChannels(points: V2TelemetryPoint[]): Channel[] {
  return CHANNELS.filter((c) => points.some((p) => p[c.key] !== null && p[c.key] !== undefined));
}

/** 三通道纵向堆叠（共享 x 轴，各自 y 轴 scale 自适应）：温度 ~66、电流 ~1、振动 ~0.03 不同量级 */
function telemetryOption(points: V2TelemetryPoint[], channels: Channel[]): EChartsCoreOption {
  const list = channels.length > 0 ? channels : CHANNELS;
  const times = points.map((p) => formatClock(p.ts));
  const gridHeight = 78;
  const gridGap = 26;
  return {
    animation: false,
    tooltip: { trigger: 'axis', ...tooltipStyle() },
    grid: list.map((_, i) => ({
      left: 62,
      right: 18,
      top: 24 + i * (gridHeight + gridGap),
      height: gridHeight,
    })),
    xAxis: list.map((_, i) => ({
      type: 'category',
      gridIndex: i,
      data: times,
      boundaryGap: false,
      axisLine: { lineStyle: { color: CHART_SPLIT } },
      axisTick: { show: false },
      axisLabel:
        i === list.length - 1 ? { color: CHART_TEXT_MUTED, fontSize: 10 } : { show: false },
    })),
    yAxis: list.map((c, i) => ({
      type: 'value',
      gridIndex: i,
      scale: true,
      name: c.label,
      nameLocation: 'middle',
      nameGap: 40,
      nameTextStyle: { color: CHART_TEXT_MUTED, fontSize: 11 },
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: CHART_TEXT_MUTED, fontSize: 10 },
      splitLine: { lineStyle: { color: CHART_SPLIT, type: 'dashed' } },
    })),
    series: list.map((c, i) => ({
      name: c.label,
      type: 'line' as const,
      xAxisIndex: i,
      yAxisIndex: i,
      data: points.map((p) => p[c.key]),
      showSymbol: false,
      connectNulls: false,
      lineStyle: { width: 1.2, color: c.color },
      itemStyle: { color: c.color },
    })),
  };
}

/** 异常标注点数按 5 分钟分桶（真实标签 is_anomaly，不是模型分数） */
function anomalyOption(
  points: V2TelemetryPoint[],
  startMs: number,
): { option: EChartsCoreOption; labeled: number; hits: number } {
  const bucketMs = ANOMALY_BUCKET_MINUTES * 60 * 1000;
  const buckets = new Map<number, number>();
  let labeled = 0;
  let hits = 0;
  for (const p of points) {
    if (p.is_anomaly === null || p.is_anomaly === undefined) continue;
    labeled += 1;
    if (p.is_anomaly) hits += 1;
    const b = Math.floor((Date.parse(p.ts) - startMs) / bucketMs);
    buckets.set(b, (buckets.get(b) ?? 0) + (p.is_anomaly ? 1 : 0));
  }
  const keys = [...buckets.keys()].sort((a, b) => a - b);
  const labels = keys.map((b) =>
    formatClock(new Date(startMs + b * bucketMs).toISOString()).slice(0, 5),
  );
  const data = keys.map((b) => buckets.get(b) ?? 0);
  const option: EChartsCoreOption = {
    animation: false,
    tooltip: { trigger: 'axis', ...tooltipStyle() },
    grid: { left: 40, right: 16, top: 20, bottom: 28 },
    xAxis: {
      type: 'category',
      data: labels,
      axisLine: { lineStyle: { color: CHART_SPLIT } },
      axisTick: { show: false },
      axisLabel: { color: CHART_TEXT_MUTED, fontSize: 10 },
    },
    yAxis: {
      type: 'value',
      minInterval: 1,
      axisLabel: { color: CHART_TEXT_MUTED, fontSize: 10 },
      splitLine: { lineStyle: { color: CHART_SPLIT, type: 'dashed' } },
    },
    series: [
      {
        name: '异常标注点数',
        type: 'bar',
        data,
        itemStyle: { color: CHART_COLORS.warning },
      },
    ],
  };
  return { option, labeled, hits };
}

export default function Production() {
  const [datasets, setDatasets] = useState<V2DatasetInfo[]>([]);
  const [dataset, setDataset] = useState('skab');
  const [replay, setReplay] = useState<V2ReplayState | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [line, setLine] = useState<V2LineState | null>(null);
  const [telemetry, setTelemetry] = useState<V2TelemetryResponse | null>(null);
  const [telemetryErr, setTelemetryErr] = useState<string | null>(null);
  const [draftOffset, setDraftOffset] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  // 首屏：数据集清单 + 当前回放状态 + 当前产线配置
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [ds, rp, ln] = await Promise.all([
          v2Get<{ items: V2DatasetInfo[] }>('/datasets'),
          v2Get<V2ReplayState>('/replay'),
          v2Get<V2LineState>('/line'),
        ]);
        if (!alive) return;
        setDatasets(ds.items);
        setReplay(rp);
        setLine(ln);
        if (rp.dataset && ds.items.some((d) => d.dataset === rp.dataset)) {
          setDataset(rp.dataset);
        }
        if (rp.cursor_ts) setCursor(rp.cursor_ts);
        setErr(null);
      } catch (e) {
        if (alive) setErr(errorText(e));
      } finally {
        if (alive) setLoaded(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // 每秒轮询回放状态（播放时游标在推进）与产线配置（模型推算卡片）
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const [rp, ln] = await Promise.all([
          v2Get<V2ReplayState>('/replay'),
          v2Get<V2LineState>('/line'),
        ]);
        if (!alive) return;
        setReplay(rp);
        setLine(ln);
        if (rp.cursor_ts) setCursor(rp.cursor_ts);
      } catch (e) {
        if (alive) setErr(errorText(e));
      }
    };
    const timer = window.setInterval(poll, 1000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  // 遥测窗口：回放时刻起 30 分钟（到末尾时回退为最后 30 分钟），随游标变化重取
  useEffect(() => {
    if (!cursor) return;
    const info = datasets.find((d) => d.dataset === dataset);
    const curMs = Date.parse(cursor);
    if (Number.isNaN(curMs)) return;
    let startMs = curMs;
    let endMs = curMs + WINDOW_MS;
    if (info) {
      const dsStart = Date.parse(info.start);
      const dsEnd = Date.parse(info.end);
      if (endMs > dsEnd) {
        endMs = dsEnd;
        startMs = Math.max(dsStart, dsEnd - WINDOW_MS);
      }
    }
    let alive = true;
    v2Get<V2TelemetryResponse>('/telemetry', {
      dataset,
      start: new Date(startMs).toISOString(),
      end: new Date(endMs).toISOString(),
      limit: 900,
    })
      .then((res) => {
        if (!alive) return;
        setTelemetry(res);
        setTelemetryErr(null);
      })
      .catch((e) => {
        if (alive) setTelemetryErr(errorText(e));
      });
    return () => {
      alive = false;
    };
  }, [dataset, cursor, datasets]);

  const post = async (body: Record<string, unknown>, okMsg?: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const next = await v2Post<V2ReplayState>('/replay', body);
      setReplay(next);
      if (next.cursor_ts) setCursor(next.cursor_ts);
      if (next.dataset) setDataset(next.dataset);
      setDraftOffset(null);
      setErr(null);
      if (okMsg) toast.success(okMsg);
    } catch (e) {
      const msg = errorText(e);
      setErr(msg);
      toast.error(msg);
    } finally {
      setBusy(false);
    }
  };

  const info = datasets.find((d) => d.dataset === dataset) ?? null;
  const rangeStartMs = info ? Date.parse(info.start) : 0;
  const rangeEndMs = info ? Date.parse(info.end) : 0;
  const totalSec = Math.max(1, Math.round((rangeEndMs - rangeStartMs) / 1000));
  const cursorSec =
    cursor && info
      ? Math.min(totalSec, Math.max(0, Math.round((Date.parse(cursor) - rangeStartMs) / 1000)))
      : 0;
  const sliderStep = Math.max(1, Math.floor(totalSec / 1000));
  const sliderValue = draftOffset ?? cursorSec;

  const switchDataset = (next: V2DatasetInfo) => {
    if (next.dataset === dataset) return;
    setDataset(next.dataset);
    setDraftOffset(null);
    void post({ action: 'seek', dataset: next.dataset, at: next.start }, `已切换到「${next.name}」`);
  };

  const togglePlay = () => {
    if (!replay) return;
    if (replay.playing) void post({ action: 'pause' });
    else void post({ action: 'play', dataset });
  };

  const changeSpeed = (n: 1 | 4 | 16) => {
    void post({ action: 'speed', speed_multiplier: n }, `回放倍速 ${n}x`);
  };

  const commitSeek = () => {
    if (draftOffset === null || !info) return;
    const at = new Date(rangeStartMs + draftOffset * 1000).toISOString();
    setDraftOffset(null);
    void post({ action: 'seek', at, dataset }, `已定位到 ${formatTime(at)}`);
  };

  const points = telemetry?.points ?? [];
  const channels = useMemo(() => activeChannels(points), [points]);
  const telemetryChart = useMemo(() => telemetryOption(points, channels), [points, channels]);
  const anomalies = useMemo(
    () => anomalyOption(points, telemetry?.start ? Date.parse(telemetry.start) : 0),
    [points, telemetry?.start],
  );

  const ds = info;
  const telemetryFootnote = ds ? (
    <span data-testid="telemetry-source">
      数据来源：{ds.name}（{ds.dataset}，真实测量） · 设备 {ds.device_id} · 窗口{' '}
      {formatTime(telemetry?.start)} ~ {formatTime(telemetry?.end)} · 采样点 {points.length}
      {telemetry && telemetry.total > 0
        ? ` / 原始 ${formatNumber(telemetry.total)} 条（抽稀 1:${telemetry.downsample_step}）`
        : ''}
      {ds.time_note ? ` · ${ds.time_note}` : ''}
    </span>
  ) : (
    '等待数据集信息…'
  );

  const unitNote = ds?.unit_notes
    ? Object.entries(ds.unit_notes)
        .map(([k, v]) => `${k}：${v}`)
        .join('；')
    : '';

  return (
    <div className="page-stack" data-testid="production-replay">
      {err && !loaded ? (
        <div className="card">
          <ErrorState error={err} />
        </div>
      ) : null}

      {/* 回放控制条 */}
      <div className="card replay-bar" data-testid="replay-bar">
        <div className="replay-bar__row">
          <span className="secondary" style={{ fontSize: 13 }}>
            数据集
          </span>
          <div className="segmented" role="group" aria-label="选择数据集">
            {datasets.map((d) => (
              <button
                key={d.dataset}
                type="button"
                className={`segmented__item${dataset === d.dataset ? ' is-active' : ''}`}
                data-testid={`dataset-${d.dataset}`}
                disabled={busy}
                onClick={() => switchDataset(d)}
              >
                {d.dataset === 'skab'
                  ? 'SKAB'
                  : d.dataset === 'milling'
                    ? '铣削刀具'
                    : d.dataset === 'phm2012'
                      ? '轴承寿命'
                      : d.dataset}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="btn btn--primary"
            data-testid="replay-toggle"
            disabled={busy || !info}
            onClick={togglePlay}
          >
            {replay?.playing ? '暂停' : '播放'}
          </button>

          <div className="segmented" role="group" aria-label="回放倍速">
            {([1, 4, 16] as const).map((n) => (
              <button
                key={n}
                type="button"
                className={`segmented__item${(replay?.speed_multiplier ?? 1) === n ? ' is-active' : ''}`}
                data-testid={`replay-speed-${n}`}
                disabled={busy}
                onClick={() => changeSpeed(n)}
              >
                {n}x
              </button>
            ))}
          </div>

          <span className="replay-bar__cursor" data-testid="replay-cursor">
            回放时刻 <span className="num">{formatTime(cursor)}</span>
          </span>
          <span className="muted replay-bar__state" data-testid="replay-state">
            {replay?.playing ? '回放中' : '已暂停'}
          </span>
        </div>

        <div className="replay-bar__timeline">
          <input
            type="range"
            className="replay-slider"
            min={0}
            max={totalSec}
            step={sliderStep}
            value={sliderValue}
            data-testid="replay-slider"
            aria-label="回放时间轴"
            disabled={!info || busy}
            onChange={(e) => setDraftOffset(Number(e.target.value))}
            onMouseUp={commitSeek}
            onTouchEnd={commitSeek}
            onKeyUp={commitSeek}
          />
          <button
            type="button"
            className="btn"
            data-testid="replay-seek"
            disabled={busy || draftOffset === null}
            onClick={commitSeek}
          >
            定位到此处
          </button>
        </div>
        <div className="card__footnote">
          时间范围 {formatTime(info?.start)} ~ {formatTime(info?.end)} · 控制接口
          <code> /api/v2/replay </code>（play / pause / seek / speed），游标按倍速推进、到末尾自动暂停
        </div>
      </div>

      {/* 真实遥测：三通道曲线 + 异常标注分布 */}
      <div className="chart-grid">
        <ChartCard
          title={`真实遥测曲线（${ds?.name ?? dataset}）`}
          option={telemetryChart}
          height={60 + Math.max(1, channels.length) * 104}
          loading={!telemetry && !telemetryErr}
          empty={points.length === 0}
          emptyText={telemetryErr ? `读取失败：${telemetryErr}` : '当前窗口内没有遥测点（数据集时间轴有间隔，拖动时间轴换一段）'}
          footnote={telemetryFootnote}
          replace
        />
        <ChartCard
          title={`异常标注分布（每 ${ANOMALY_BUCKET_MINUTES} 分钟）`}
          option={anomalies.option}
          height={60 + Math.max(1, channels.length) * 104}
          loading={!telemetry && !telemetryErr}
          empty={anomalies.labeled === 0}
          emptyText="该数据集没有异常标签（未标注正常/异常）"
          footnote={
            <span data-testid="anomaly-source">
              真实异常标签：窗口内标注点 {anomalies.labeled} 个，其中异常 {anomalies.hits} 个 · 来源{' '}
              {ds?.dataset ?? '—'} 的 <code>is_anomaly</code> 字段（非模型分数）
            </span>
          }
        />
      </div>

      {unitNote ? (
        <div className="muted" style={{ fontSize: 12 }} data-testid="unit-note">
          单位口径：{unitNote}
        </div>
      ) : null}

      {/* 模型推算：当前产线配置下的节拍 / 合格率 / 线速 / 瓶颈 */}
      <div className="card" data-testid="model-section">
        <div className="card__title-row">
          <h3 className="card__title">模型推算（当前产线配置）</h3>
          <span className="model-tag" title="由 /api/v2/line 瓶颈模型推算，source=model">
            模型推算
          </span>
        </div>
        <div className="kpi-row">
          <MetricCard
            label="节拍（模型推算）"
            value={line ? line.pace_per_hour.toFixed(1) : '—'}
            unit="件/时"
            tone={line?.blocked_by ? 'crit' : 'normal'}
            delta={line?.blocked_by ? `整线阻塞：${line.blocked_by}` : '3600 ÷ 瓶颈有效节拍'}
          />
          <MetricCard
            label="合格率（模型推算）"
            value={line ? formatPercent(line.qualified_rate, 0) : '—'}
            delta="速度 > 1.0 每 +1.0 扣 2 个百分点；异常惩罚取最严"
          />
          <MetricCard
            label="线速"
            value={line ? `×${line.speed_factor.toFixed(1)}` : '—'}
            delta="0.5x – 2.0x"
          />
          <MetricCard
            label="瓶颈工位"
            value={line?.bottleneck?.device_id ?? '—'}
            delta={
              line?.bottleneck
                ? `额定 ${line.bottleneck.nominal_cycle_seconds} s · 有效 ${line.bottleneck.effective_cycle_seconds} s`
                : undefined
            }
          />
        </div>
        <div className="card__footnote">
          以上四项由 <code>/api/v2/line</code> 的瓶颈模型推算（<code>source=model</code>），只取决于当前产线配置，
          与所选真实数据集的传感信号无关；调整设备或线速请到「产线配置」页。真实数据集只提供传感信号与异常/磨损/寿命标签，
          不提供真实产量计数——此处不把模型推算表述为实测产量。
        </div>
      </div>
    </div>
  );
}
