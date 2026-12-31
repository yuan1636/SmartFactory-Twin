/**
 * V2 模型分析页（/analysis，P5）：时序预测 / 异常检测 / 剩余寿命 三个 tab。
 *
 * 所有数字来自 /api/v2/ml/models 与 /api/v2/ml/{forecast,anomaly,rul}（训练脚本落库的评估结果），
 * 页面不写死任何指标；每块下方标注模型版本、训练时间、切分口径与数据来源。
 */

import { useEffect, useMemo, useState } from 'react';
import type { EChartsCoreOption } from 'echarts/core';
import { anomalyScoreOption, forecastCompareOption, rulCurveOption } from '../charts/v2Ml';
import { ChartCard } from '../components/ChartCard';
import { MetricCard } from '../components/MetricCard';
import {
  errorText,
  v2Get,
  type V2AnomalyResponse,
  type V2ForecastResponse,
  type V2ForecastSeries,
  type V2ModelInfo,
  type V2ModelsResponse,
  type V2RulResponse,
} from '../services/apiV2';
import { formatNumber, formatTime } from '../services/format';
import { CHART_COLORS } from '../styles/chartColors';

type TabKey = 'forecast' | 'anomaly' | 'rul';
type ChannelKey = 'temperature' | 'vibration' | 'current';

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'forecast', label: '时序预测' },
  { key: 'anomaly', label: '异常检测' },
  { key: 'rul', label: '剩余寿命' },
];

const CHANNELS: Array<{ key: ChannelKey; label: string; color: string }> = [
  { key: 'temperature', label: '温度 ℃', color: CHART_COLORS.seriesTemp },
  { key: 'vibration', label: '振动 g', color: CHART_COLORS.seriesVibration },
  { key: 'current', label: '电流 A', color: CHART_COLORS.seriesCurrent },
];

const num = (v: unknown, digits = 2): string => {
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(digits) : '—';
};

const pctText = (v: unknown, digits = 1): string => {
  const n = Number(v);
  return Number.isFinite(n) ? `${n.toFixed(digits)}%` : '—';
};

interface ForecastMetrics {
  per_channel?: Record<string, { mae: number; rmse: number; improvement_vs_naive_pct: number }>;
  overall_mae?: number;
  overall_rmse?: number;
  naive_overall_mae?: number;
  window?: number;
  horizon?: number;
  train_windows?: number;
  test_windows?: number;
  split?: { train?: string[]; test?: string[] };
}

interface AnomalyMetrics {
  is_main?: boolean;
  fit_windows?: number;
  calib_windows?: number;
  pr_auc?: number;
  precision?: number;
  recall?: number;
  f1?: number;
  threshold?: number;
  window_total?: number;
  window_hit_rate?: number;
  lead_time_median_seconds?: number;
  window_seconds?: number;
  threshold_quantile?: number;
  train_windows?: number;
  test_windows?: number;
  split?: { train?: string[]; test?: string[] };
  score?: string;
}

interface RulMetrics {
  rul_target?: string;
  rmse_steps?: number;
  mae_steps?: number;
  rmse_minutes?: number;
  mae_minutes?: number;
  phm_score_mean?: number;
  phm_score_min?: number;
  window_steps?: number;
  window_seconds?: number;
  rul_unit?: string;
  train_windows?: number;
  test_windows?: number;
  split?: { train_bearings?: string[]; test_bearing?: string };
}

function modelLine(m: V2ModelInfo | undefined | null): string {
  if (!m) return '—';
  return `${m.model_id} · v${m.version} · 训练于 ${formatTime(m.trained_at)}`;
}

export default function Analysis() {
  const [tab, setTab] = useState<TabKey>('forecast');
  const [channel, setChannel] = useState<ChannelKey>('temperature');
  const [models, setModels] = useState<V2ModelInfo[]>([]);
  const [forecast, setForecast] = useState<V2ForecastResponse | null>(null);
  const [anomaly, setAnomaly] = useState<V2AnomalyResponse | null>(null);
  const [rul, setRul] = useState<V2RulResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [mm, fc, an, ru] = await Promise.all([
          v2Get<V2ModelsResponse>('/ml/models'),
          v2Get<V2ForecastResponse>('/ml/forecast', { device_id: 'CONV-01' }),
          v2Get<V2AnomalyResponse>('/ml/anomaly', { device_id: 'CONV-01', limit: 1200 }),
          v2Get<V2RulResponse>('/ml/rul', { device_id: 'AIR-01' }),
        ]);
        if (!alive) return;
        setModels(mm.items);
        setForecast(fc);
        setAnomaly(an);
        setRul(ru);
        setError(null);
      } catch (e) {
        if (alive) setError(errorText(e));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const forecastModels = useMemo(() => {
    const order = ['v2_forecast_patchtst', 'v2_forecast_lstm', 'v2_forecast_naive'];
    return (forecast?.models ?? []).slice().sort((a, b) => order.indexOf(a.model_id) - order.indexOf(b.model_id));
  }, [forecast?.models]);
  const mainForecast: V2ForecastSeries | undefined =
    forecast?.series.find((s) => s.model_id === 'v2_forecast_patchtst') ?? forecast?.series[0];
  const anomalyModels = anomaly?.models ?? [];
  const anomalyMain = anomalyModels.find((m) => Boolean((m.metrics as AnomalyMetrics).is_main) || m.model_id === 'v2_anomaly_lstmae');
  const anomalyIso = anomalyModels.find((m) => m.model_id === 'v2_anomaly_isoforest');
  const rulModels = rul?.models ?? [];

  const forecastChart = useMemo<EChartsCoreOption>(() => {
    const pts = mainForecast?.points ?? [];
    const yTrue = pts.map((p) => p.predictions[channel]?.y_true ?? null);
    const colors: Record<string, string> = {
      v2_forecast_patchtst: CHART_COLORS.warning,
      v2_forecast_lstm: CHART_COLORS.seriesVibration,
      v2_forecast_naive: CHART_COLORS.planned,
    };
    const series: Array<{ name: string; color: string; y: number[] }> = [
      { name: '真实值（h=24）', color: CHART_COLORS.primary, y: yTrue as number[] },
    ];
    for (const s of forecast?.series ?? []) {
      series.push({
        name: s.name,
        color: colors[s.model_id] ?? CHART_COLORS.ok,
        y: s.points.map((p) => p.predictions[channel]?.y_pred ?? 0),
      });
    }
    return forecastCompareOption(pts, CHANNELS.find((c) => c.key === channel)?.label ?? channel, series);
  }, [mainForecast, forecast?.series, channel]);

  const anomalyChart = useMemo<EChartsCoreOption>(
    () => anomalyScoreOption(anomaly?.points ?? []),
    [anomaly?.points],
  );

  const rulChart = useMemo<EChartsCoreOption>(() => rulCurveOption(rul?.curves ?? []), [rul?.curves]);

  const latestTrained = models
    .map((m) => m.trained_at)
    .filter((x): x is string => Boolean(x))
    .sort()
    .pop();

  const fm = mainForecast?.model_id
    ? ((forecast?.models ?? []).find((m) => m.model_id === mainForecast.model_id)?.metrics as ForecastMetrics | undefined)
    : undefined;
  const am = anomalyMain?.metrics as AnomalyMetrics | undefined;
  const rm = (rulModels.find((m) => m.model_id === 'v2_rul_cnnlstm')?.metrics ?? {}) as RulMetrics;

  return (
    <div className="page-stack" data-testid="analysis-page">
      {error ? (
        <div className="line-config__error" role="alert">
          模型接口读取失败：{error}
        </div>
      ) : null}

      <div className="card" style={{ padding: '10px 16px' }}>
        <div className="replay-bar__row">
          <div className="segmented" role="group" aria-label="模型任务">
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                className={`segmented__item${tab === t.key ? ' is-active' : ''}`}
                data-testid={`tab-${t.key}`}
                onClick={() => setTab(t.key)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <span className="muted" data-testid="model-registry-summary" style={{ fontSize: 12 }}>
            已注册模型 {models.length} 个（v2_model_versions） · 最近训练 {formatTime(latestTrained)} · 评估明细
            artifacts/v2/eval_report.json
          </span>
        </div>
        <div className="muted" data-testid="analysis-note" style={{ fontSize: 12, marginTop: 6 }}>
          本页为模型输出与测试集评估结果（模型推算，非实测）：真实测量数据来自 SKAB / PHM 2012 公开数据集，
          所有指标来自 /api/v2/ml/* 与 artifacts/v2/eval_report.json，图下标注数据集、设备与接口。
        </div>
      </div>

      {!loading && models.length === 0 ? (
        <div className="card">
          <div className="state-block">
            <div className="state-block__title">还没有训练好的模型</div>
            <div className="state-block__hint">
              运行 <code>python -m ml.v2.run_all</code> 训练预测 / 异常 / RUL 三类模型，结果会写入
              v2_model_versions 与 v2_ml_results，本页随后可见。
            </div>
          </div>
        </div>
      ) : null}

      {/* ======================= 时序预测 ======================= */}
      {tab === 'forecast' ? (
        <div className="stack" data-testid="panel-forecast">
          <div className="kpi-row">
            <MetricCard
              label="PatchTST 总 MAE（模型推算）"
              value={fm ? num(fm.overall_mae, 4) : '—'}
              delta={fm?.naive_overall_mae ? `naive 基线 ${num(fm.naive_overall_mae, 4)}` : undefined}
            />
            <MetricCard
              label="窗口 / 预测步长"
              value={fm?.window !== undefined && fm?.horizon !== undefined ? `${fm.window} / ${fm.horizon}` : '—'}
              delta="1 步 = 1 s（SKAB 原始采样）"
            />
            <MetricCard
              label="训练 / 测试窗口"
              value={fm ? `${formatNumber(fm.train_windows)} / ${formatNumber(fm.test_windows)}` : '—'}
              delta={fm?.split ? `train ${fm.split.train?.join('+') ?? '—'} · test ${fm.split.test?.join('+') ?? '—'}` : undefined}
            />
            <MetricCard
              label="数据与设备"
              value="SKAB"
              delta="CONV-01 · 真实水泵试验台三通道"
            />
          </div>

          <div className="card" data-testid="forecast-table-card">
            <div className="card__title-row">
              <h3 className="card__title">模型对比（测试集 2020-03-09，时间切分）</h3>
              <span className="muted" style={{ marginLeft: 'auto', fontSize: 12 }}>
                指标来自 /api/v2/ml/models
              </span>
            </div>
            <div className="table-wrap">
              <table className="table" data-testid="forecast-table">
                <thead>
                  <tr>
                    <th>模型</th>
                    <th>温度 MAE</th>
                    <th>振动 MAE</th>
                    <th>电流 MAE</th>
                    <th>总 MAE</th>
                    <th>总 RMSE</th>
                    <th>较 naive 降幅</th>
                  </tr>
                </thead>
                <tbody>
                  {forecastModels.map((m) => {
                    const mt = m.metrics as ForecastMetrics;
                    const imp =
                      mt.naive_overall_mae && mt.naive_overall_mae > 0 && mt.overall_mae !== undefined
                        ? ((mt.naive_overall_mae - Number(mt.overall_mae)) / mt.naive_overall_mae) * 100
                        : NaN;
                    return (
                      <tr key={m.model_id} data-testid={`forecast-row-${m.model_id}`} data-model={m.model_id}>
                        <td>
                          {m.name}
                          {m.model_id === 'v2_forecast_patchtst' ? <span className="bottleneck-tag">主</span> : null}
                        </td>
                        <td className="num">{num(mt.per_channel?.temperature?.mae, 4)}</td>
                        <td className="num">{num(mt.per_channel?.vibration?.mae, 4)}</td>
                        <td className="num">{num(mt.per_channel?.current?.mae, 4)}</td>
                        <td className="num">{num(mt.overall_mae, 4)}</td>
                        <td className="num">{num(mt.overall_rmse, 4)}</td>
                        <td className="num">{Number.isFinite(imp) ? pctText(imp, 2) : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="card__footnote">
              MAE / RMSE 为原始单位、覆盖 h=1..24 全部步；"较 naive 降幅" = (naive 总 MAE − 模型总 MAE) / naive 总
              MAE（正 = 优于末值重复基线）。主模型 {modelLine(mainForecast ? (forecast?.models ?? []).find((m) => m.model_id === mainForecast.model_id) : null)}
            </div>
          </div>

          <ChartCard
            title={`预测对比：真实值 vs 各模型（h=24，通道：${CHANNELS.find((c) => c.key === channel)?.label}）`}
            option={forecastChart}
            height={280}
            loading={loading}
            empty={(mainForecast?.points ?? []).length === 0}
            emptyText="尚无预测结果（模型未训练或未落库）"
            footnote={
              <span data-testid="forecast-source">
                数据来源：{mainForecast?.points?.[0]?.ts ?? '—'} 起测试集末尾等距抽样的 {mainForecast?.points.length ?? 0} 个窗口
                （h=24 单步预测） · 设备 CONV-01 · 模型 {mainForecast?.model_id ?? '—'} · 接口 /api/v2/ml/forecast
              </span>
            }
            extra={
              <div className="segmented" role="group" aria-label="选择通道">
                {CHANNELS.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    className={`segmented__item${channel === c.key ? ' is-active' : ''}`}
                    data-testid={`channel-${c.key}`}
                    onClick={() => setChannel(c.key)}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            }
          />
        </div>
      ) : null}

      {/* ======================= 异常检测 ======================= */}
      {tab === 'anomaly' ? (
        <div className="stack" data-testid="panel-anomaly">
          <div className="kpi-row">
            <MetricCard
              label="LSTM-AE PR-AUC（主）"
              value={am ? num(am.pr_auc, 4) : '—'}
              delta={am ? `阈值 = 训练正常窗口 ${Math.round(Number(am.threshold_quantile ?? 0.99) * 100)}% 分位` : undefined}
            />
            <MetricCard
              label="Precision / Recall"
              value={am ? `${num(am.precision, 3)} / ${num(am.recall, 3)}` : '—'}
              delta={am ? `F1 ${num(am.f1, 3)}` : undefined}
            />
            <MetricCard
              label="窗口命中率"
              value={am ? pctText(Number(am.window_hit_rate) * 100, 1) : '—'}
              delta={am ? `共 ${am.window_total} 段真实异常` : undefined}
            />
            <MetricCard
              label="检出提前量（中位）"
              value={am ? num(am.lead_time_median_seconds, 1) : '—'}
              unit="秒"
              delta="正 = 提前报，负 = 滞后"
            />
          </div>

          <div className="card" data-testid="anomaly-table-card">
            <div className="card__title-row">
              <h3 className="card__title">模型对比（测试集 2020-03-09，时间切分）</h3>
              <span className="muted" style={{ marginLeft: 'auto', fontSize: 12 }}>
                指标来自 /api/v2/ml/models
              </span>
            </div>
            <div className="table-wrap">
              <table className="table" data-testid="anomaly-table">
                <thead>
                  <tr>
                    <th>模型</th>
                    <th>PR-AUC</th>
                    <th>Precision</th>
                    <th>Recall</th>
                    <th>F1</th>
                    <th>窗口命中率</th>
                    <th>提前量中位</th>
                    <th>阈值</th>
                  </tr>
                </thead>
                <tbody>
                  {[anomalyMain, anomalyIso].filter(Boolean).map((m) => {
                    const mt = m!.metrics as AnomalyMetrics;
                    const isMain = m!.model_id === anomalyMain?.model_id;
                    return (
                      <tr key={m!.model_id} data-testid={`anomaly-row-${m!.model_id}`} data-model={m!.model_id}>
                        <td>
                          {m!.name}
                          {isMain ? <span className="bottleneck-tag">主</span> : null}
                        </td>
                        <td className="num">{num(mt.pr_auc, 4)}</td>
                        <td className="num">{num(mt.precision, 3)}</td>
                        <td className="num">{num(mt.recall, 3)}</td>
                        <td className="num">{num(mt.f1, 3)}</td>
                        <td className="num">{pctText(Number(mt.window_hit_rate) * 100, 1)}</td>
                        <td className="num">{num(mt.lead_time_median_seconds, 1)} s</td>
                        <td className="num">{num(mt.threshold, 5)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="card__footnote">
              拟合集：2020-02-08 正常窗口（{am?.fit_windows ?? '—'} 个）；阈值校准集：2020-03-01 正常窗口（{am?.calib_windows ?? '—'} 个，留出）；测试集
              2020-03-09 全量（{am?.test_windows ?? '—'} 个窗口）。按天中位数/IQR 鲁棒归一化 · 窗口 {am?.window_seconds ?? 60} s ·
              分数口径：{am?.score ?? '—'} · 主模型 {modelLine(anomalyMain)}
            </div>
          </div>

          <ChartCard
            title={`异常分数曲线（主模型 LSTM-AE，测试集 2020-03-09；底部红条 = 真实异常区间）`}
            option={anomalyChart}
            height={300}
            loading={loading}
            empty={(anomaly?.points ?? []).length === 0}
            emptyText="尚无异常分数（模型未训练或未落库）"
            footnote={
              <span data-testid="anomaly-source">
                数据来源：SKAB / CONV-01 测试集 2020-03-09 · 窗口内标注点 {anomaly?.total ?? 0} 个（抽稀 1:{anomaly?.downsample_step ?? 1}，显示{' '}
                {anomaly?.count ?? 0} 点）· 区间 {formatTime(anomaly?.start)} ~ {formatTime(anomaly?.end)} · 模型{' '}
                {anomaly?.model_id ?? '—'} · 接口 /api/v2/ml/anomaly
              </span>
            }
          />
        </div>
      ) : null}

      {/* ======================= 剩余寿命 ======================= */}
      {tab === 'rul' ? (
        <div className="stack" data-testid="panel-rul">
          <div className="kpi-row">
            <MetricCard
              label="CNN-LSTM RMSE（主）"
              value={rm.rmse_steps !== undefined ? num(rm.rmse_steps, 1) : '—'}
              unit="步"
              delta={rm.rmse_minutes !== undefined ? `≈ ${num(rm.rmse_minutes, 1)} 分钟（1 步 = 10 s）` : undefined}
            />
            <MetricCard
              label="CNN-LSTM MAE"
              value={rm.mae_steps !== undefined ? num(rm.mae_steps, 1) : '—'}
              unit="步"
              delta={rm.mae_minutes !== undefined ? `≈ ${num(rm.mae_minutes, 1)} 分钟` : undefined}
            />
            <MetricCard
              label="PHM S-score（均值）"
              value={rm.phm_score_mean !== undefined ? num(rm.phm_score_mean, 1) : '—'}
              delta="100 完美；晚报 α=10、早报 α=13"
            />
            <MetricCard
              label="测试轴承 / 窗口"
              value={rm.split?.test_bearing ?? '—'}
              delta={rm.test_windows !== undefined ? `${rm.test_windows} 个测试窗口（训练 ${rm.train_windows ?? '—'}）` : undefined}
            />
          </div>

          <div className="card" data-testid="rul-table-card">
            <div className="card__title-row">
              <h3 className="card__title">模型对比（按轴承划分：训练 {rm.split?.train_bearings?.join(' + ') ?? '—'}，测试 {rm.split?.test_bearing ?? '—'}）</h3>
              <span className="muted" style={{ marginLeft: 'auto', fontSize: 12 }}>
                指标来自 /api/v2/ml/models
              </span>
            </div>
            <div className="table-wrap">
              <table className="table" data-testid="rul-table">
                <thead>
                  <tr>
                    <th>模型</th>
                    <th>RMSE（步）</th>
                    <th>MAE（步）</th>
                    <th>RMSE（分钟）</th>
                    <th>MAE（分钟）</th>
                    <th>PHM S-score 均值</th>
                    <th>S-score 最小值</th>
                  </tr>
                </thead>
                <tbody>
                  {rulModels.map((m) => {
                    const mt = m.metrics as RulMetrics;
                    return (
                      <tr key={m.model_id} data-testid={`rul-row-${m.model_id}`} data-model={m.model_id}>
                        <td>
                          {m.name}
                          {m.model_id === 'v2_rul_cnnlstm' ? <span className="bottleneck-tag">主</span> : null}
                        </td>
                        <td className="num">{num(mt.rmse_steps, 1)}</td>
                        <td className="num">{num(mt.mae_steps, 1)}</td>
                        <td className="num">{num(mt.rmse_minutes, 1)}</td>
                        <td className="num">{num(mt.mae_minutes, 1)}</td>
                        <td className="num">{num(mt.phm_score_mean, 1)}</td>
                        <td className="num">{num(mt.phm_score_min, 1)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="card__footnote">
              RUL 单位：{rm.rul_unit ?? '1 步 = 10 s'}；窗口 {rm.window_steps ?? 32} 步（{rm.window_seconds ?? 320} s）；目标为
              {rm.rul_target ?? '分段线性 RUL'}（健康期 RUL 不可辨识，按常见做法截顶）。PHM S-score：e = pred − true，晚报（e&gt;0）α=10、早报
              α=13，s = 100·exp(−ln2·|e|/α)，取均值与最小值。主模型
              {modelLine(rulModels.find((m) => m.model_id === 'v2_rul_cnnlstm'))}
            </div>
          </div>

          <ChartCard
            title={`测试轴承 RUL 曲线：真实 vs 预测（${rul?.curves?.[0]?.bearing ?? rm.split?.test_bearing ?? '—'}）`}
            option={rulChart}
            height={300}
            loading={loading}
            empty={(rul?.curves ?? []).every((c) => c.points.length === 0)}
            emptyText="尚无 RUL 曲线（模型未训练或未落库）"
            footnote={
              <span data-testid="rul-source">
                数据来源：PHM 2012 Bearing（真实加速寿命试验，振动通道，每文件 10 s）· 测试轴承 {rul?.curves?.[0]?.bearing ?? '—'} ·
                每 8 窗取 1 点（共 {rul?.curves?.[0]?.points.length ?? 0} 点）· 设备 AIR-01 · 接口 /api/v2/ml/rul
              </span>
            }
          />
        </div>
      ) : null}
    </div>
  );
}
