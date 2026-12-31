/**
 * V2 工厂总览页（/overview）：纯三维单线 + 当前线速/瓶颈/节拍卡片。
 *
 * 线状态来自 /api/v2/line（2 秒轮询），节拍与合格率是瓶颈模型推算（source="model"），
 * 不是实测产量——卡片上直接标注"模型推算"。配置改动在 /line 页做。
 * 调试钩子 window.__lineDebug 由 lineScene 在 DEV 下挂出，供验收脚本读 draw call 与运动状态。
 */

import { useEffect, useRef, useState } from 'react';
import { v2Get } from '../services/apiV2';
import { formatPercent } from '../services/format';
import { CHART_COLORS } from '../styles/chartColors';
import type { V2LineState } from '../three/v2/lineLayout';
import { createLineScene, type LinePreset, type LineSceneHandle } from '../three/v2/lineScene';

const PRESETS: Array<{ key: LinePreset; label: string }> = [
  { key: 'overview', label: '总览' },
  { key: 'line', label: '产线' },
  { key: 'close', label: '特写' },
];

const TYPE_NAME: Record<string, string> = {
  CNC: '数控加工中心',
  ROB: '机械臂',
  CONV: '输送段',
  INSP: '检测台',
  AIR: '空压机',
  PUMP: '冷却泵',
};

export default function Overview() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<LineSceneHandle | null>(null);
  const [line, setLine] = useState<V2LineState | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fps, setFps] = useState<number | null>(null);

  // 创建场景（只一次）
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const handle = createLineScene(host, (id) => setSelected(id));
    sceneRef.current = handle;
    const fpsTimer = window.setInterval(() => {
      setFps(handle.getStats().fps);
    }, 1000);
    return () => {
      window.clearInterval(fpsTimer);
      handle.dispose();
      sceneRef.current = null;
    };
  }, []);

  // 轮询线状态
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const data = await v2Get<V2LineState>('/line');
        if (!alive) return;
        setLine(data);
        sceneRef.current?.setLine(data);
        setError(null);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      }
    };
    void load();
    const timer = window.setInterval(load, 2000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    sceneRef.current?.setSelected(selected);
  }, [selected]);

  const stations = line?.stations ?? [];
  const selectedStation = selected ? stations.find((s) => s.device_id === selected) ?? null : null;
  const blocked = line?.blocked_by ?? null;

  const statusLine = !line
    ? error
      ? `线状态读取失败：${error}`
      : '等待线状态…'
    : blocked
      ? `整线阻塞：${blocked} 未运行 · 节拍 0`
      : `节拍 ${line.pace_per_hour} 件/时 · 瓶颈 ${line.bottleneck?.device_id ?? '—'} ${line.bottleneck?.nominal_cycle_seconds ?? '—'} s · 线速 ×${line.speed_factor.toFixed(1)} · 合格率 ${(line.qualified_rate * 100).toFixed(0)}%`;

  return (
    <div className="overview overview--stage" data-testid="line-overview">
      <div className="viewport" style={{ height: '100%' }} ref={hostRef} data-testid="line-scene">
        <div className="viewport__overlay-top">
          <span className="stage-status" data-testid="line-status">
            {statusLine}
          </span>
          <div className="viewport__preset-row">
            {PRESETS.map((p) => (
              <button
                key={p.key}
                type="button"
                className="btn btn--ghost"
                onClick={() => sceneRef.current?.setPreset(p.key)}
              >
                {p.label}
              </button>
            ))}
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => {
                setSelected(null);
                sceneRef.current?.setPreset('overview');
              }}
            >
              重置视角
            </button>
          </div>
          <span className="stage-status" data-testid="line-fps">
            {fps === null ? '— fps' : `${fps} fps`}
          </span>
        </div>

        {/* 工位列表：点击行等价于三维点击（selected 同步到场景描边） */}
        <div className="line-stations" data-testid="line-stations">
          {stations.map((s) => (
            <button
              key={s.device_id}
              type="button"
              className={`line-stations__item${selected === s.device_id ? ' is-active' : ''}${s.enabled && s.status === 'RUNNING' ? '' : ' is-blocked'}`}
              onClick={() => setSelected(s.device_id)}
            >
              <span className="line-stations__id">{s.device_id}</span>
              <span className="line-stations__name">{TYPE_NAME[s.device_type] ?? s.device_type}</span>
              <span className="line-stations__cycle">{s.nominal_cycle_seconds}s</span>
            </button>
          ))}
        </div>

        {/* 线速 / 瓶颈 / 节拍 / 合格率卡片：数值全部来自 /api/v2/line，标注"模型推算" */}
        <div className="line-kpi" data-testid="line-kpi">
          <div className="line-kpi__cell">
            <div className="line-kpi__label">线速</div>
            <div className="line-kpi__value num" data-testid="kpi-speed">
              ×{(line?.speed_factor ?? 1).toFixed(1)}
            </div>
          </div>
          <div className="line-kpi__cell">
            <div className="line-kpi__label">瓶颈工位</div>
            <div className="line-kpi__value num" data-testid="kpi-bottleneck">
              {line?.bottleneck?.device_id ?? '—'}
            </div>
            <div className="line-kpi__sub">
              {line?.bottleneck ? `有效节拍 ${line.bottleneck.effective_cycle_seconds} s` : '—'}
            </div>
          </div>
          <div className="line-kpi__cell">
            <div className="line-kpi__label">
              节拍{' '}
              <span className="model-tag" title="由瓶颈模型推算（source=model），不是实测产量">
                模型推算
              </span>
            </div>
            <div className="line-kpi__value num" data-testid="kpi-pace">
              {line ? line.pace_per_hour.toFixed(1) : '—'}
              <span className="line-kpi__unit">件/时</span>
            </div>
            <div className="line-kpi__sub">{blocked ? `阻塞：${blocked}` : '3600 ÷ 瓶颈有效节拍'}</div>
          </div>
          <div className="line-kpi__cell">
            <div className="line-kpi__label">
              合格率{' '}
              <span className="model-tag" title="由速度-质量权衡与异常惩罚推算（source=model）">
                模型推算
              </span>
            </div>
            <div className="line-kpi__value num" data-testid="kpi-qualified">
              {line ? formatPercent(line.qualified_rate, 0) : '—'}
            </div>
            <div className="line-kpi__sub">速度 &gt; 1.0 每 +1.0 扣 2 个百分点</div>
          </div>
        </div>

        {selectedStation ? (
          <div className="device-detail device-detail--float" data-testid="line-detail">
            <div className="device-detail__head">
              <span
                className="status-dot"
                style={{
                  background:
                    selectedStation.enabled && selectedStation.status === 'RUNNING'
                      ? CHART_COLORS.ok
                      : CHART_COLORS.danger,
                }}
              />
              <span className="device-detail__title">{selectedStation.device_id}</span>
              <span className="device-detail__name">
                {TYPE_NAME[selectedStation.device_type] ?? selectedStation.device_type}
              </span>
              <button
                type="button"
                className="btn btn--ghost device-detail__close"
                aria-label="关闭详情"
                onClick={() => setSelected(null)}
              >
                ×
              </button>
            </div>
            <div className="device-detail__metrics">
              <span>工序位置 {selectedStation.position}</span>
              <span>额定节拍 {selectedStation.nominal_cycle_seconds} s</span>
              <span>当前节拍 {selectedStation.effective_cycle_seconds ?? '—'} s</span>
              <span>状态 {selectedStation.enabled ? selectedStation.status : '已停用'}</span>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
