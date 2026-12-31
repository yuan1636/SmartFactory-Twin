/**
 * V2 模型分析页（/analysis）的图表配置（P5）。
 * 每个图都带"数值来源"脚注（在页面卡片上），这里只负责把接口返回画成图。
 */

import type { EChartsCoreOption } from 'echarts/core';
import { CHART_SPLIT, CHART_TEXT_MUTED, tooltipStyle } from './init';
import { CHART_COLORS } from '../styles/chartColors';
import type { V2AnomalyPoint, V2ForecastPoint, V2RulCurve } from '../services/apiV2';
import { formatClock, formatTimeShort } from '../services/format';

const axisX = (data: string[]) => ({
  type: 'category' as const,
  data,
  axisLine: { lineStyle: { color: CHART_SPLIT } },
  axisTick: { show: false },
  axisLabel: { color: CHART_TEXT_MUTED, fontSize: 10 },
});

const axisY = (name?: string) => ({
  type: 'value' as const,
  scale: true,
  name,
  nameTextStyle: { color: CHART_TEXT_MUTED, fontSize: 11 },
  axisLine: { show: false },
  axisTick: { show: false },
  axisLabel: { color: CHART_TEXT_MUTED, fontSize: 10 },
  splitLine: { lineStyle: { color: CHART_SPLIT, type: 'dashed' } },
});

const grid = { left: 56, right: 18, top: 30, bottom: 30 };

/** 时序预测对比：真实值（h=24）vs PatchTST / LSTM 预测 */
export function forecastCompareOption(
  points: V2ForecastPoint[],
  channel: string,
  series: Array<{ name: string; color: string; y: number[] }>,
): EChartsCoreOption {
  const labels = points.map((p) => formatTimeShort(p.ts));
  return {
    animation: false,
    tooltip: { trigger: 'axis', ...tooltipStyle() },
    legend: { top: 0, textStyle: { color: CHART_TEXT_MUTED, fontSize: 11 }, itemWidth: 14, itemHeight: 8 },
    grid,
    xAxis: axisX(labels),
    yAxis: axisY(channel),
    series: series.map((s) => ({
      name: s.name,
      type: 'line' as const,
      data: s.y,
      showSymbol: false,
      lineStyle: { width: 1.4, color: s.color },
      itemStyle: { color: s.color },
    })),
  };
}

/** 异常分数曲线（主模型，降采样）+ 底部独立红条带标注真实异常区间 */
export function anomalyScoreOption(points: V2AnomalyPoint[]): EChartsCoreOption {
  const labels = points.map((p) => formatClock(p.ts));
  // 重建误差跨越多个数量级，用对数纵轴；0 值做下界保护（log 轴要求 > 0）
  const positives = points.filter((p) => p.score > 0).map((p) => p.score);
  const minPos = positives.length ? Math.min(...positives) : 1e-6;
  const floor = minPos * 0.5;
  const scores = points.map((p) => Math.max(p.score, floor));
  const labelBand = points.map((p) => (p.is_anomaly ? 1 : 0));

  return {
    animation: false,
    tooltip: {
      trigger: 'axis',
      ...tooltipStyle(),
      formatter: (params: unknown) => {
        const arr = Array.isArray(params) ? params : [params];
        const p = arr[0] as { dataIndex?: number };
        const idx = p?.dataIndex ?? 0;
        const item = points[idx];
        if (!item) return '';
        return `${item.ts}<br/>分数 ${Number(item.score).toFixed(5)}<br/>真实标签 ${item.is_anomaly ? '异常' : '正常'} · 预测 ${item.pred ? '异常' : '正常'}`;
      },
    },
    axisPointer: { link: [{ xAxisIndex: 'all' }] },
    grid: [
      { left: 56, right: 18, top: 24, height: 216 },
      { left: 56, right: 18, top: 252, height: 14 },
    ],
    xAxis: [
      {
        type: 'category',
        gridIndex: 0,
        data: labels,
        boundaryGap: false,
        axisLine: { lineStyle: { color: CHART_SPLIT } },
        axisTick: { show: false },
        axisLabel: { show: false },
      },
      {
        type: 'category',
        gridIndex: 1,
        data: labels,
        boundaryGap: false,
        axisLine: { lineStyle: { color: CHART_SPLIT } },
        axisTick: { show: false },
        axisLabel: { color: CHART_TEXT_MUTED, fontSize: 10 },
      },
    ],
    yAxis: [
      {
        ...axisY('异常分数（log）'),
        type: 'log' as const,
        logBase: 10,
        min: floor,
        gridIndex: 0,
        axisLabel: {
          color: CHART_TEXT_MUTED,
          fontSize: 10,
          formatter: (v: number) => (v >= 1 ? String(v) : v.toExponential(0)),
        },
      },
      {
        type: 'value' as const,
        gridIndex: 1,
        min: 0,
        max: 1,
        show: false,
      },
    ],
    series: [
      {
        name: '异常分数',
        type: 'line',
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: scores,
        showSymbol: false,
        lineStyle: { width: 1.6, color: CHART_COLORS.seriesCurrent },
        itemStyle: { color: CHART_COLORS.seriesCurrent },
      },
      {
        name: '真实异常区间',
        type: 'bar',
        xAxisIndex: 1,
        yAxisIndex: 1,
        data: labelBand,
        barWidth: '100%',
        itemStyle: { color: CHART_COLORS.danger },
        silent: true,
      },
    ],
  };
}

/** RUL 曲线：真实剩余寿命 vs CNN-LSTM / XGBoost 预测（按测试轴承序列） */
export function rulCurveOption(curves: V2RulCurve[]): EChartsCoreOption {
  const main = curves.find((c) => c.points.length > 0);
  const len = main?.points.length ?? 0;
  const labels = Array.from({ length: len }, (_, i) =>
    main ? formatTimeShort(main.points[i]?.ts ?? '') : String(i),
  );
  const trueRul = main?.points.map((p) => p.true_rul) ?? [];
  const colors: Record<string, string> = {
    v2_rul_cnnlstm: CHART_COLORS.warning,
    v2_rul_xgboost: CHART_COLORS.seriesVibration,
  };
  return {
    animation: false,
    tooltip: { trigger: 'axis', ...tooltipStyle() },
    legend: { top: 0, textStyle: { color: CHART_TEXT_MUTED, fontSize: 11 }, itemWidth: 14, itemHeight: 8 },
    grid,
    xAxis: axisX(labels),
    yAxis: axisY('剩余寿命（步，1 步 = 10 s）'),
    series: [
      {
        name: '真实 RUL',
        type: 'line',
        data: trueRul,
        showSymbol: false,
        lineStyle: { width: 2, color: CHART_COLORS.primary },
        itemStyle: { color: CHART_COLORS.primary },
      },
      ...curves.map((c) => ({
        name: c.name,
        type: 'line' as const,
        data: c.points.map((p) => p.pred_rul),
        showSymbol: false,
        lineStyle: { width: 1.4, color: colors[c.model_id] ?? CHART_COLORS.ok, type: 'dashed' as const },
        itemStyle: { color: colors[c.model_id] ?? CHART_COLORS.ok },
      })),
    ],
  };
}
