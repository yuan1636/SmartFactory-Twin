/**
 * V2 接口客户端（/api/v2）。与 api.ts 分开：V1 接口契约冻结，V2 走自己的基址。
 * 错误体与 V1 一致（{code, message, detail}），所以复用 ApiError，页面用同一套 describeError。
 */

import { ApiError, buildQuery, type QueryParams } from './api';

const BASE = '/api/v2';
const TIMEOUT_MS = 8000;

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(`${BASE}${path}`, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const raw = await response.text();
    let payload: unknown = null;
    if (raw) {
      try {
        payload = JSON.parse(raw);
      } catch {
        payload = null;
      }
    }
    if (!response.ok) {
      if (response.status >= 500 && payload === null) {
        throw new ApiError('BACKEND_UNAVAILABLE', '后端不可达', 0);
      }
      const err = (payload ?? {}) as { code?: string; message?: string; detail?: unknown[] };
      throw new ApiError(
        err.code ?? 'UNKNOWN',
        err.message ?? `HTTP ${response.status}`,
        response.status,
        err.detail,
      );
    }
    return payload as T;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (e instanceof DOMException && e.name === 'AbortError') {
      throw new ApiError('TIMEOUT', '请求超时', 0);
    }
    throw new ApiError('NETWORK_ERROR', e instanceof Error ? e.message : '网络错误', 0);
  } finally {
    clearTimeout(timer);
  }
}

export function v2Get<T>(path: string, params?: QueryParams): Promise<T> {
  return request<T>('GET', path + buildQuery(params));
}

export function v2Post<T>(path: string, body?: unknown): Promise<T> {
  return request<T>('POST', path, body);
}

export function v2Patch<T>(path: string, body?: unknown): Promise<T> {
  return request<T>('PATCH', path, body);
}

export function v2Delete<T>(path: string): Promise<T> {
  return request<T>('DELETE', path);
}

/** 把未知异常收成一行可显示的中文文案（后端 ApiError 直接取 message）。 */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  return e instanceof Error ? e.message : String(e);
}

// ---------- 响应类型（与 app/routers/v2*.py 对齐） ----------

export interface V2LineEvent {
  id: number;
  ts: string;
  event_type: string;
  payload: Record<string, unknown>;
}

export interface V2LineEvents {
  total: number;
  page: number;
  page_size: number;
  items: V2LineEvent[];
}

export interface V2CreatedDevice {
  device_id: string;
  device_type: string;
  position: number | null;
  is_aux: boolean;
  nominal_cycle_seconds: number | null;
}

export interface V2AddDeviceResponse {
  created: V2CreatedDevice;
  line: import('../three/v2/lineLayout').V2LineState;
}

export interface V2ReplayState {
  dataset: string | null;
  playing: boolean;
  cursor_ts: string | null;
  speed_multiplier: number;
  range: { start: string; end: string } | null;
  updated_at: string;
}

export interface V2DatasetInfo {
  dataset: string;
  name: string;
  device_id: string;
  rows: number;
  start: string;
  end: string;
  devices?: number;
  channel_points?: Record<string, number>;
  anomaly_points?: number;
  labeled_points?: number;
  source: string;
  description: string;
  unit_notes?: Record<string, string>;
  time_note?: string;
}

export interface V2TelemetryPoint {
  ts: string;
  device_id: string;
  dataset: string;
  running_status: string;
  is_anomaly: boolean | null;
  temperature: number | null;
  vibration: number | null;
  current: number | null;
  speed: number | null;
}

export interface V2TelemetryResponse {
  dataset: string;
  device_id: string | null;
  start: string | null;
  end: string | null;
  count: number;
  total: number;
  downsample_step: number;
  truncated: boolean;
  points: V2TelemetryPoint[];
}
