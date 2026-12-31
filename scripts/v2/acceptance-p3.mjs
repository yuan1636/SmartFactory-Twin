/**
 * P3 三维单线验收（docs/spec_v2.md §6 / §9）。
 *
 * 前置：后端 8000 与前端 5173 在跑，Chrome 已开 remote-debugging-port=9222。
 * 用法：node scripts/v2/acceptance-p3.mjs [截图目录，默认 output/p3]
 *
 * 判据：
 *  1. /overview 页面能挂起单线场景，场景 draw call ≤ 100；
 *  2. 场景里工位数与 /api/v2/line 一致（初始 6 工位 + 2 辅助）；
 *  3. 物料在动、滚筒在转、机械臂在摆；
 *  4. PATCH 线速 2.0 后节拍与物料速度翻倍（约 2 倍），恢复 1.0 后回落；
 *  5. POST 加一台 CNC 后场景多一台（7 工位），DELETE 后恢复 6 台；
 *  6. 截图存 output/p3/line_p3.png。
 *
 * 所有对后端的改动都在 finally 里恢复（speed=1.0、删除新增设备）。
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { CDP, Session, sleep, check, summarize } from '../lib/cdp.mjs';

const API = 'http://127.0.0.1:8000/api/v2';
const SHOT_DIR = process.argv[2] ?? 'output/p3';
mkdirSync(SHOT_DIR, { recursive: true });

const json = async (path, init) => {
  const res = await fetch(`${API}${path}`, init);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

const tab = await (await fetch(`${CDP}/json/new?about:blank`, { method: 'PUT' })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
const session = new Session(ws);
await session.send('Page.enable');
await session.send('Runtime.enable');
await session.send('Emulation.setDeviceMetricsOverride', {
  width: 1440,
  height: 900,
  deviceScaleFactor: 1,
  mobile: false,
});
await session.evaluate(`location.href = 'http://127.0.0.1:5173/overview'`);

let ready = false;
for (let i = 0; i < 30; i += 1) {
  try {
    ready = await session.evaluate(`Boolean(window.__lineDebug && window.__lineDebug.line().line_id)`);
  } catch {
    ready = false;
  }
  if (ready) break;
  await sleep(1000);
}
check('/overview 页面挂载单线场景且拿到 /api/v2/line', ready, ready ? 'window.__lineDebug 就绪' : '30s 内未就绪');

const readLine = async () => JSON.parse(await session.evaluate(`JSON.stringify(window.__lineDebug.line())`));
const readProfile = async () => JSON.parse(await session.evaluate(`JSON.stringify(window.__lineDebug.profile())`));

let createdId = null;
try {
  const profile = await readProfile();
  check('场景 draw call ≤ 100', profile.sceneCalls <= 100, `sceneCalls=${profile.sceneCalls} shadow=${profile.shadowCalls} total=${profile.totalCalls}`);

  const initial = await readLine();
  const stations = initial.devices.filter((d) => !['AIR', 'PUMP'].includes(d.deviceType));
  const aux = initial.devices.filter((d) => ['AIR', 'PUMP'].includes(d.deviceType));
  check('场景 6 个生产工位 + 2 辅助', stations.length === 6 && aux.length === 2,
    `stations=[${stations.map((d) => d.deviceId).join(',')}] aux=[${aux.map((d) => d.deviceId).join(',')}]`);

  // 运动：1.2 秒后物料位移 / 滚筒角度 / 机械臂角度
  const s1 = { line: await readLine(), profile: await readProfile() };
  const t0 = Date.now();
  await sleep(1300);
  const s2 = { line: await readLine() };
  const dt = (Date.now() - t0) / 1000;
  const dx = Math.abs(s2.line.items[0] - s1.line.items[0]);
  check('物料在沿带移动', dx > 0.4, `${dx.toFixed(2)} m / ${dt.toFixed(1)} s`);
  const rollersMoved = s2.line.rollers.filter((r, i) => Math.abs(r.angle - s1.line.rollers[i].angle) > 0.2).length;
  check('输送机滚筒在自转', rollersMoved >= 1, `${rollersMoved} 组滚筒角度变化`);
  const armMoved = s2.line.arms.some((a, i) => Math.abs(a.angle - s1.line.arms[i].angle) > 0.01);
  check('机械臂在摆动', armMoved, `arms=${JSON.stringify(s2.line.arms)}`);

  const speed1 = dx / dt; // m/s @ 1.0x

  // 调速 2.0x
  const patched = await json('/line/speed', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ speed_factor: 2.0 }),
  });
  check('PATCH /line/speed 2.0 生效', patched.status === 200 && patched.body.speed_factor === 2.0,
    `status=${patched.status} pace=${patched.body?.pace_per_hour}`);
  await sleep(2600); // 等页面 2s 轮询把新线速推给场景
  const fast = await readLine();
  check('三维场景收到 2.0x 线速', fast.speed_factor === 2.0, `speed_factor=${fast.speed_factor}`);

  const f1 = await readLine();
  const tf0 = Date.now();
  await sleep(1300);
  const f2 = await readLine();
  const speed2 = Math.abs(f2.items[0] - f1.items[0]) / ((Date.now() - tf0) / 1000);
  check('2.0x 线速下物料速度约翻倍（1.5~2.8 倍）', speed2 > speed1 * 1.5 && speed2 < speed1 * 2.8,
    `1.0x=${speed1.toFixed(2)} m/s → 2.0x=${speed2.toFixed(2)} m/s（${(speed2 / speed1).toFixed(2)}×）`);

  const shot = await session.send('Page.captureScreenshot', { format: 'png' });
  const buf = Buffer.from(shot.data, 'base64');
  writeFileSync(`${SHOT_DIR}/line_p3.png`, buf);
  check('页面截图已保存', buf.length > 30000, `${SHOT_DIR}/line_p3.png（${(buf.length / 1024).toFixed(0)} KB）`);

  await json('/line/speed', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ speed_factor: 1.0 }),
  });

  // 增设备 → 场景多一台；删掉 → 恢复
  const added = await json('/line/devices', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ device_type: 'CNC' }),
  });
  createdId = added.body?.created?.device_id ?? null;
  check('POST /line/devices 新增 CNC', added.status === 201 && Boolean(createdId),
    `created=${createdId} position=${added.body?.created?.position}`);
  await sleep(2600);
  const withAdded = await readLine();
  const stationIds = withAdded.devices.map((d) => d.deviceId);
  check('三维场景出现新增设备（7 工位）', stationIds.includes(createdId) && withAdded.devices.length >= 9,
    `devices=${stationIds.join(',')}`);

  const removed = await json(`/line/devices/${createdId}`, { method: 'DELETE' });
  check('DELETE 恢复 6 工位', removed.status === 200 && removed.body.stations.length === 6,
    `status=${removed.status} stations=${removed.body?.stations?.length}`);
  createdId = null;
  await sleep(2600);
  const back = await readLine();
  check('三维场景移除设备后回到 6 工位', back.devices.length === 8,
    `devices=${back.devices.length}（6 工位 + 2 辅助）`);

  const finalProfile = await readProfile();
  check('增删后 draw call 仍 ≤ 100', finalProfile.sceneCalls <= 100, `sceneCalls=${finalProfile.sceneCalls}`);
} finally {
  // 无论成败都恢复现场
  try {
    await json('/line/speed', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ speed_factor: 1.0 }),
    });
  } catch {
    /* ignore */
  }
  if (createdId) {
    try {
      await json(`/line/devices/${createdId}`, { method: 'DELETE' });
    } catch {
      /* ignore */
    }
  }
  await fetch(`${CDP}/json/close/${tab.id}`);
  ws.close();
}

const code = summarize();
process.exit(code);
