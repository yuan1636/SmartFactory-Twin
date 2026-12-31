/**
 * V2 产线配置页（/line）：设备列表（顺序/类型/节拍/状态）、增删设备、启停、
 * 线速滑杆（0.5x–2.0x）、瓶颈高亮、变更记录。
 *
 * 所有数字来自 /api/v2/line（瓶颈模型推算，source=model）；每次变更后立即重取。
 * 约束违反时后端回 409 + 原因，页面在顶部红条与 toast 同时显示，不吞错。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { MetricCard } from '../components/MetricCard';
import { toast } from '../components/Toast';
import { errorText, v2Delete, v2Get, v2Patch, v2Post, type V2LineEvent, type V2LineEvents } from '../services/apiV2';
import { formatPercent, formatTimeShort } from '../services/format';
import type { V2LineState } from '../three/v2/lineLayout';

const TYPE_NAME: Record<string, string> = {
  CNC: '数控加工中心',
  ROB: '机械臂',
  CONV: '输送段',
  INSP: '检测台',
  AIR: '空压机',
  PUMP: '冷却泵',
};

const PROD_TYPES = ['CNC', 'ROB', 'INSP', 'CONV'] as const;
const AUX_TYPES = ['AIR', 'PUMP'] as const;

const EVENT_LABEL: Record<string, string> = {
  device_added: '新增设备',
  device_removed: '移除设备',
  device_toggled: '启停变更',
  speed_changed: '线速调整',
};

function describeEvent(ev: V2LineEvent): string {
  const p = ev.payload ?? {};
  const typeName = TYPE_NAME[String(p.device_type)] ?? String(p.device_type ?? '');
  switch (ev.event_type) {
    case 'device_added':
      return `新增 ${String(p.device_id)}（${typeName}，额定 ${String(p.nominal_cycle_seconds ?? '—')} s）`;
    case 'device_removed':
      return `移除 ${String(p.device_id)}（${typeName}）`;
    case 'device_toggled':
      return `${String(p.device_id)} ${p.enabled ? '启用' : '停用'}`;
    case 'speed_changed':
      return `线速 ×${Number(p.before).toFixed(1)} → ×${Number(p.after).toFixed(1)}`;
    default:
      return ev.event_type;
  }
}

export default function LineConfig() {
  const [line, setLine] = useState<V2LineState | null>(null);
  const [events, setEvents] = useState<V2LineEvent[]>([]);
  const [eventTotal, setEventTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // null = 跟随服务端线速；拖动滑杆后为本地草稿，应用成功后回到 null
  const [speedDraft, setSpeedDraft] = useState<number | null>(null);
  const [addType, setAddType] = useState<string>('CNC');
  const [addIndex, setAddIndex] = useState<string>('end');
  const mounted = useRef(true);

  const load = useCallback(async () => {
    try {
      const [l, e] = await Promise.all([
        v2Get<V2LineState>('/line'),
        v2Get<V2LineEvents>('/line/events', { page_size: 20 }),
      ]);
      if (!mounted.current) return;
      setLine(l);
      setEvents(e.items);
      setEventTotal(e.total);
    } catch (err) {
      if (mounted.current) setError(errorText(err));
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void load();
    const timer = window.setInterval(() => void load(), 2000);
    return () => {
      mounted.current = false;
      window.clearInterval(timer);
    };
  }, [load]);

  /** 统一动作包装：成功清错、失败把后端 message 显示到红条（不吞 409 原因） */
  const run = async (fn: () => Promise<unknown>, okMsg: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
      setError(null);
      toast.success(okMsg);
      await load();
    } catch (err) {
      const msg = errorText(err);
      setError(msg);
      toast.error(msg);
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const stations = line?.stations ?? [];
  const aux = line?.aux ?? [];
  const speedValue = speedDraft ?? line?.speed_factor ?? 1;
  const speedDirty = Math.abs(speedValue - (line?.speed_factor ?? 1)) > 1e-9;
  const addingAux = (AUX_TYPES as readonly string[]).includes(addType);

  const applySpeed = () => {
    const target = Math.round(speedValue * 10) / 10;
    void run(async () => {
      await v2Patch<V2LineState>('/line/speed', { speed_factor: target });
      if (mounted.current) setSpeedDraft(null);
    }, `线速已设为 ×${target.toFixed(1)}`);
  };

  const addDevice = () => {
    const body: Record<string, unknown> = { device_type: addType };
    if (!addingAux && addIndex !== 'end') body.insert_index = Number(addIndex);
    void run(async () => {
      const res = await v2Post<{ created?: { device_id?: string } }>('/line/devices', body);
      if (mounted.current) setAddIndex('end');
      toast.info(`已添加 ${res?.created?.device_id ?? addType}`);
    }, '设备已添加');
  };

  const removeDevice = (deviceId: string) => {
    void run(() => v2Delete<V2LineState>(`/line/devices/${deviceId}`), `已删除 ${deviceId}`);
  };

  const toggleDevice = (deviceId: string, nextEnabled: boolean) => {
    void run(
      () => v2Patch<V2LineState>(`/line/devices/${deviceId}`, { enabled: nextEnabled }),
      `${deviceId} 已${nextEnabled ? '启用' : '停用'}`,
    );
  };

  return (
    <div className="line-config stack" data-testid="line-config">
      {error ? (
        <div className="line-config__error" role="alert" data-testid="line-error">
          操作未生效：{error}
        </div>
      ) : null}

      <div className="kpi-row" data-testid="line-summary">
        <MetricCard
          label="线速"
          value={line ? `×${line.speed_factor.toFixed(1)}` : '—'}
          delta="范围 0.5x – 2.0x"
        />
        <MetricCard
          label="瓶颈工位"
          value={line?.bottleneck?.device_id ?? '—'}
          delta={line?.bottleneck ? `额定 ${line.bottleneck.nominal_cycle_seconds} s · 有效 ${line.bottleneck.effective_cycle_seconds} s` : undefined}
        />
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
          delta="速度 > 1.0 每 +1.0 扣 2 个百分点"
        />
      </div>

      <div className="line-config__grid">
        <div className="card" data-testid="stations-card">
          <div className="card__title-row">
            <h3 className="card__title">生产工位（{stations.length}）</h3>
            <span className="card__footnote" style={{ marginLeft: 'auto' }}>
              按顺序串行 · 瓶颈工位决定整线节拍
            </span>
          </div>
          <div className="table-wrap">
            <table className="table" data-testid="station-table">
              <thead>
                <tr>
                  <th>顺序</th>
                  <th>设备</th>
                  <th>类型</th>
                  <th>额定节拍</th>
                  <th>有效节拍</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {stations.map((s) => {
                  const isBottleneck = line?.bottleneck?.device_id === s.device_id;
                  return (
                    <tr
                      key={s.device_id}
                      data-testid={`station-${s.device_id}`}
                      className={isBottleneck ? 'is-bottleneck' : undefined}
                    >
                      <td className="num">{s.position}</td>
                      <td>
                        <span className="num">{s.device_id}</span>
                        {isBottleneck ? <span className="bottleneck-tag">瓶颈</span> : null}
                      </td>
                      <td>{TYPE_NAME[s.device_type] ?? s.device_type}</td>
                      <td className="num">{s.nominal_cycle_seconds} s</td>
                      <td className="num">{s.effective_cycle_seconds ?? '—'} s</td>
                      <td>{s.enabled ? s.status : '已停用'}</td>
                      <td className="line-config__ops">
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          data-testid={`toggle-${s.device_id}`}
                          disabled={busy}
                          onClick={() => toggleDevice(s.device_id, !s.enabled)}
                        >
                          {s.enabled ? '停用' : '启用'}
                        </button>
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          data-testid={`delete-${s.device_id}`}
                          disabled={busy}
                          onClick={() => removeDevice(s.device_id)}
                        >
                          删除
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <h3 className="card__title" style={{ marginTop: 16 }}>
            辅助设备（{aux.length}）
          </h3>
          <div className="table-wrap">
            <table className="table" data-testid="aux-table">
              <thead>
                <tr>
                  <th>设备</th>
                  <th>类型</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {aux.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="muted">
                      无辅助设备
                    </td>
                  </tr>
                ) : (
                  aux.map((a) => (
                    <tr key={a.device_id} data-testid={`aux-${a.device_id}`}>
                      <td className="num">{a.device_id}</td>
                      <td>{TYPE_NAME[a.device_type] ?? a.device_type}</td>
                      <td>{a.enabled ? '启用' : '已停用'}</td>
                      <td className="line-config__ops">
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          data-testid={`toggle-${a.device_id}`}
                          disabled={busy}
                          onClick={() => toggleDevice(a.device_id, !a.enabled)}
                        >
                          {a.enabled ? '停用' : '启用'}
                        </button>
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          data-testid={`delete-${a.device_id}`}
                          disabled={busy}
                          onClick={() => removeDevice(a.device_id)}
                        >
                          删除
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="stack">
          <div className="card" data-testid="speed-card">
            <h3 className="card__title">线速调节</h3>
            <div className="line-config__speed-row">
              <input
                type="range"
                min={0.5}
                max={2}
                step={0.1}
                value={speedValue}
                data-testid="speed-slider"
                aria-label="线速倍率"
                onChange={(e) => setSpeedDraft(Number(e.target.value))}
              />
              <span className="num line-config__speed-value" data-testid="speed-value">
                ×{speedValue.toFixed(1)}
              </span>
            </div>
            <div className="line-config__speed-foot">
              <span className="muted">0.5x – 2.0x；每 +1.0 合格率扣 2 个百分点</span>
              <button
                type="button"
                className="btn btn--primary"
                data-testid="speed-apply"
                disabled={busy || !speedDirty}
                onClick={applySpeed}
              >
                应用线速
              </button>
            </div>
          </div>

          <div className="card" data-testid="add-card">
            <h3 className="card__title">添加设备</h3>
            <div className="line-config__add-row">
              <label className="field">
                类型
                <select
                  className="select"
                  data-testid="add-type"
                  value={addType}
                  onChange={(e) => setAddType(e.target.value)}
                >
                  {[...PROD_TYPES, ...AUX_TYPES].map((t) => (
                    <option key={t} value={t}>
                      {t} · {TYPE_NAME[t]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                插入位置
                <select
                  className="select"
                  data-testid="add-index"
                  value={addIndex}
                  disabled={addingAux}
                  onChange={(e) => setAddIndex(e.target.value)}
                >
                  <option value="end">{addingAux ? '辅助设备不占工位' : '末尾'}</option>
                  {stations.map((s) => (
                    <option key={s.device_id} value={String(s.position)}>
                      工位 {s.position} 之前（{s.device_id}）
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="btn btn--primary"
                data-testid="add-device"
                disabled={busy}
                onClick={addDevice}
              >
                添加设备
              </button>
            </div>
            <div className="card__footnote">
              约束：生产工位 ≥ 2 且 CNC / INSP / CONV 各 ≥ 1；辅助 AIR / PUMP 各至多 1；总设备 ≤ 12。新增
              CNC 默认额定节拍 100 s（见 config/v2/line.json）。
            </div>
          </div>

          <div className="card" data-testid="events-card">
            <div className="card__title-row">
              <h3 className="card__title">变更记录</h3>
              <span className="card__footnote" style={{ marginLeft: 'auto' }}>
                共 {eventTotal} 条
              </span>
            </div>
            <ul className="line-config__events" data-testid="line-events">
              {events.length === 0 ? (
                <li className="muted">暂无变更</li>
              ) : (
                events.map((ev) => (
                  <li key={ev.id} data-event-type={ev.event_type}>
                    <span className="line-config__event-tag">{EVENT_LABEL[ev.event_type] ?? ev.event_type}</span>
                    <span className="line-config__event-text">{describeEvent(ev)}</span>
                    <span className="muted num line-config__event-ts">{formatTimeShort(ev.ts)}</span>
                  </li>
                ))
              )}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
