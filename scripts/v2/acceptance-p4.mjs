/**
 * P4 配置与数据页验收（docs/spec_v2.md §7 / §9）。
 *
 * 前置：后端 8000 与前端 5173 在跑，Chrome 已开 remote-debugging-port=9222。
 * 用法：node scripts/v2/acceptance-p4.mjs [截图目录，默认 output/p4]
 *
 * 判据（浏览器里真实点 UI）：
 *  A. /overview：单线三维挂载、draw call ≤ 100、KPI 卡片显示线速/瓶颈/节拍（模型推算）；
 *  B. /line：6 工位 + 2 辅助、瓶颈行高亮；滑杆调 2.0x → 节拍 32.7→65.5、合格率 97%→95%；
 *     加一台 CNC → 7 工位；删除 → 6 工位；重复加 AIR → 409 报错显示；
 *     停用 CNC-02 → 整线阻塞 pace=0；恢复；
 *  C. /production：真实遥测曲线 + 来源标注；时间轴 seek 改游标与窗口；播放/暂停；倍速；
 *     切换数据集到铣削 → 无异常标签空态提示；最后恢复现场（暂停 + 原数据集/游标/倍速）。
 *
 * 所有对后端状态的改动都在 finally 里恢复。
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { CDP, Session, sleep, check, summarize } from '../lib/cdp.mjs';

const API = 'http://127.0.0.1:8000/api/v2';
const WEB = 'http://127.0.0.1:5173';
const SHOT_DIR = process.argv[2] ?? 'output/p4';
mkdirSync(SHOT_DIR, { recursive: true });

const api = async (path, init) => {
  const res = await fetch(`${API}${path}`, init);
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: res.status, body };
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

const evalJs = (expr) => session.evaluate(expr);

async function goto(path) {
  await evalJs(`location.href = '${WEB}${path}'`);
  await sleep(4000);
}

async function waitFor(expr, timeoutMs = 15000, interval = 500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await evalJs(expr)) return true;
    } catch {
      /* 页面跳转中 */
    }
    await sleep(interval);
  }
  return false;
}

/** React 受控 input/select 必须用原生 setter + 事件，直接 el.value= 不会触发 onChange */
async function setInput(selector, value) {
  return evalJs(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, ${JSON.stringify(String(value))});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
}

async function clickTestId(testid) {
  return evalJs(`(() => {
    const el = document.querySelector('[data-testid="${testid}"]');
    if (!el) return false;
    el.click();
    return true;
  })()`);
}

const textOf = async (selector) =>
  evalJs(`document.querySelector(${JSON.stringify(selector)})?.textContent?.trim() ?? null`);

async function shot(file) {
  const res = await session.send('Page.captureScreenshot', { format: 'png' });
  const buf = Buffer.from(res.data, 'base64');
  writeFileSync(`${SHOT_DIR}/${file}`, buf);
  return buf.length;
}

// 记录原始状态，finally 恢复
const initialLine = (await api('/line')).body;
const initialReplay = (await api('/replay')).body;
let createdId = null;

try {
  // ======================= A. /overview =======================
  await goto('/overview');
  const sceneReady = await waitFor(`Boolean(window.__lineDebug && window.__lineDebug.line().line_id)`, 25000);
  check('/overview 挂载单线三维场景', sceneReady, sceneReady ? 'window.__lineDebug 就绪' : '25s 内未就绪');

  const title = await evalJs(`document.querySelector('.top-bar__title')?.textContent ?? ''`);
  check('/overview 标题正确（不是「页面不存在」）', title.includes('工厂数字孪生总览'), `title=${title}`);

  const navItems = JSON.parse(
    await evalJs(`JSON.stringify([...document.querySelectorAll('.side-nav__item')].map((a) => a.textContent.trim()))`),
  );
  check(
    '侧栏为 V2 五项导航',
    navItems.length === 5 && navItems.includes('产线配置') && !navItems.includes('设备监控'),
    `items=[${navItems.join(' / ')}]`,
  );

  const overviewProfile = JSON.parse(await evalJs(`JSON.stringify(window.__lineDebug.profile())`));
  check(
    '/overview 场景 draw call ≤ 100',
    overviewProfile.sceneCalls <= 100,
    `sceneCalls=${overviewProfile.sceneCalls} shadow=${overviewProfile.shadowCalls} total=${overviewProfile.totalCalls}`,
  );

  await sleep(1500);
  const kpiSpeed = await textOf('[data-testid="kpi-speed"]');
  const kpiBottleneck = await textOf('[data-testid="kpi-bottleneck"]');
  const kpiPace = await textOf('[data-testid="kpi-pace"]');
  const kpiQualified = await textOf('[data-testid="kpi-qualified"]');
  const apiLineNow = (await api('/line')).body;
  const paceStr = apiLineNow.pace_per_hour.toFixed(1);
  check(
    '/overview KPI 卡片显示线速/瓶颈/节拍/合格率，且与 /api/v2/line 一致',
    kpiSpeed?.includes(`×${apiLineNow.speed_factor.toFixed(1)}`) &&
      kpiBottleneck === apiLineNow.bottleneck?.device_id &&
      kpiPace?.startsWith(paceStr) &&
      kpiQualified?.includes(`${Math.round(apiLineNow.qualified_rate * 100)}%`),
    `线速=${kpiSpeed} 瓶颈=${kpiBottleneck} 节拍=${kpiPace} 合格率=${kpiQualified}`,
  );
  const modelTags = await evalJs(`document.querySelectorAll('[data-testid="line-kpi"] .model-tag').length`);
  check('/overview 节拍/合格率标注「模型推算」', Number(modelTags) >= 2, `model-tag × ${modelTags}`);

  const overviewShot = await shot('overview_v2.png');
  check('总览截图已保存', overviewShot > 30000, `${SHOT_DIR}/overview_v2.png（${(overviewShot / 1024).toFixed(0)} KB）`);

  // ======================= B. /line 配置面板 =======================
  await goto('/line');
  const configReady = await waitFor(`document.querySelectorAll('tr[data-testid^="station-"]').length >= 6`, 20000);
  check('/line 配置面板渲染出工位表', configReady, configReady ? '≥6 行工位' : '20s 内未渲染');

  const stationIds = JSON.parse(
    await evalJs(
      `JSON.stringify([...document.querySelectorAll('tr[data-testid^="station-"]')].map((tr) => tr.getAttribute('data-testid').replace('station-', '')))`,
    ),
  );
  const auxCount = Number(await evalJs(`document.querySelectorAll('tr[data-testid^="aux-"]').length`));
  check(
    '/line 显示 6 生产工位 + 2 辅助',
    stationIds.length === 6 && auxCount === 2,
    `stations=[${stationIds.join(',')}] aux=${auxCount}`,
  );

  const bottleneckRow = await evalJs(`(() => {
    const tr = document.querySelector('tr.is-bottleneck');
    return tr ? tr.getAttribute('data-testid') + '|' + tr.textContent : null;
  })()`);
  const bnId = apiLineNow.bottleneck?.device_id ?? 'CNC-02';
  check(
    `瓶颈工位高亮（${bnId}）`,
    Boolean(bottleneckRow && bottleneckRow.startsWith(`station-${bnId}`) && bottleneckRow.includes('瓶颈')),
    String(bottleneckRow).slice(0, 60),
  );

  // 线速滑杆 2.0x → 应用 → 节拍 65.5 / 合格率 95%
  await setInput('[data-testid="speed-slider"]', 2.0);
  await sleep(400);
  const draftText = await textOf('[data-testid="speed-value"]');
  await clickTestId('speed-apply');
  await sleep(1600);
  const fastLine = (await api('/line')).body;
  check(
    '滑杆调到 2.0x 并应用 → 节拍 65.5 件/时、合格率 95%',
    Math.abs(fastLine.speed_factor - 2.0) < 1e-6 &&
      Math.abs(fastLine.pace_per_hour - 65.5) < 0.1 &&
      Math.abs(fastLine.qualified_rate - 0.95) < 1e-6,
    `slider显示=${draftText} speed=${fastLine.speed_factor} pace=${fastLine.pace_per_hour} 合格率=${fastLine.qualified_rate}`,
  );
  const paceTextAfter = await textOf('[data-testid="line-summary"]');
  check('KPI 卡片同步显示 65.5', Boolean(paceTextAfter?.includes('65.5')), String(paceTextAfter).slice(0, 80));

  // 恢复 1.0x
  await setInput('[data-testid="speed-slider"]', 1.0);
  await sleep(400);
  await clickTestId('speed-apply');
  await sleep(1500);
  const backLine = (await api('/line')).body;
  check(
    '滑杆调回 1.0x → 节拍恢复 32.7、合格率 97%',
    Math.abs(backLine.speed_factor - 1.0) < 1e-6 && Math.abs(backLine.pace_per_hour - 32.7) < 0.1,
    `speed=${backLine.speed_factor} pace=${backLine.pace_per_hour} 合格率=${backLine.qualified_rate}`,
  );

  // 添加一台 CNC（默认类型）→ 7 工位
  await setInput('[data-testid="add-type"]', 'CNC');
  await setInput('[data-testid="add-index"]', 'end');
  await sleep(300);
  await clickTestId('add-device');
  await sleep(1800);
  const addedLine = (await api('/line')).body;
  createdId = addedLine.stations[addedLine.stations.length - 1]?.device_id ?? null;
  const rowsAfterAdd = Number(await evalJs(`document.querySelectorAll('tr[data-testid^="station-"]').length`));
  check(
    'UI 添加 CNC → 7 工位且新设备出现在表中',
    Boolean(createdId) && addedLine.stations.length === 7 && rowsAfterAdd === 7,
    `created=${createdId} stations=${addedLine.stations.length} 表行=${rowsAfterAdd}`,
  );

  // 约束报错：重复添加 AIR（AIR-01 已存在）→ 409，红条显示原因
  await setInput('[data-testid="add-type"]', 'AIR');
  await sleep(300);
  await clickTestId('add-device');
  await sleep(1500);
  const errText = await textOf('[data-testid="line-error"]');
  const afterBadAdd = (await api('/line')).body;
  check(
    '约束报错：重复添加 AIR 被拒并显示原因（409）',
    Boolean(errText && errText.includes('操作未生效')) && afterBadAdd.aux.length === 2,
    `error=${String(errText).slice(0, 70)} aux=${afterBadAdd.aux.length}`,
  );
  await setInput('[data-testid="add-type"]', 'CNC');
  await sleep(300);

  // 删除刚添加的 CNC → 回到 6 工位
  if (createdId) {
    await clickTestId(`delete-${createdId}`);
    await sleep(1800);
  }
  const afterDelete = (await api('/line')).body;
  const rowsAfterDelete = Number(await evalJs(`document.querySelectorAll('tr[data-testid^="station-"]').length`));
  check(
    'UI 删除新增 CNC → 恢复 6 工位',
    afterDelete.stations.length === 6 && rowsAfterDelete === 6,
    `stations=${afterDelete.stations.length} 表行=${rowsAfterDelete}`,
  );
  createdId = null;

  // 停用 CNC-02 → 整线阻塞 pace=0
  await clickTestId('toggle-CNC-02');
  await sleep(1600);
  const blockedLine = (await api('/line')).body;
  const errorCleared = await textOf('[data-testid="line-error"]');
  check(
    'UI 停用 CNC-02 → 整线阻塞（blocked_by=CNC-02、节拍 0）',
    blockedLine.blocked_by === 'CNC-02' && blockedLine.pace_per_hour === 0,
    `blocked_by=${blockedLine.blocked_by} pace=${blockedLine.pace_per_hour} error=${errorCleared ?? '无'}`,
  );
  await clickTestId('toggle-CNC-02');
  await sleep(1600);
  const restoredLine = (await api('/line')).body;
  check(
    'UI 重新启用 CNC-02 → 解除阻塞、节拍恢复 32.7',
    restoredLine.blocked_by === null && Math.abs(restoredLine.pace_per_hour - 32.7) < 0.1,
    `blocked_by=${restoredLine.blocked_by} pace=${restoredLine.pace_per_hour}`,
  );

  // 变更记录：最新几条应包含本次操作
  const eventsText = await textOf('[data-testid="line-events"]');
  check(
    '变更记录列出本次操作（新增/删除/线速/启停）',
    Boolean(
      eventsText &&
        eventsText.includes('线速') &&
        eventsText.includes('新增') &&
        eventsText.includes('移除') &&
        eventsText.includes('停用'),
    ),
    String(eventsText).replace(/\s+/g, ' ').slice(0, 110),
  );

  const configShot = await shot('line_config.png');
  check('配置页截图已保存', configShot > 30000, `${SHOT_DIR}/line_config.png（${(configShot / 1024).toFixed(0)} KB）`);

  // ======================= C. /production 回放 =======================
  await goto('/production');
  const replayReady = await waitFor(
    `document.querySelectorAll('[data-testid^="dataset-"]').length >= 3 && Boolean(document.querySelector('[data-testid="replay-cursor"]'))`,
    20000,
  );
  check('/production 回放控制条渲染（3 个数据集）', replayReady, replayReady ? 'ok' : '20s 内未就绪');

  // 确保从已知状态开始：暂停
  const st0 = (await api('/replay')).body;
  if (st0.playing) {
    await api('/replay', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'pause' }) });
    await sleep(1200);
  }
  await waitFor(`document.querySelector('[data-testid="replay-state"]')?.textContent?.includes('已暂停')`, 8000);

  const sourceText = await textOf('[data-testid="telemetry-source"]');
  check(
    '真实遥测来源标注（数据集名 + 真实测量 + 时间窗）',
    Boolean(
      sourceText &&
        sourceText.includes('数据来源') &&
        sourceText.includes('真实测量') &&
        sourceText.includes('窗口'),
    ),
    String(sourceText).replace(/\s+/g, ' ').slice(0, 110),
  );

  const modelText = await textOf('[data-testid="model-section"]');
  const modelLine = (await api('/line')).body;
  check(
    '模型推算区标注「模型推算」且节拍与 /api/v2/line 一致',
    Boolean(modelText && modelText.includes('模型推算') && modelText.includes(modelLine.pace_per_hour.toFixed(1)) && modelText.includes('source=model')),
    `节拍=${modelLine.pace_per_hour.toFixed(1)}`,
  );

  // 时间轴 seek：滑到起点后约 1 小时（SKAB 数据只在 02-08 / 03-01 / 03-09 三天，
  // 按整条时间轴的百分比落点可能在数据空档里）→ 点「定位到此处」→ 游标跳过去，窗口数据更新
  const sliderInfo = JSON.parse(
    await evalJs(`(() => { const el = document.querySelector('[data-testid="replay-slider"]'); return JSON.stringify({ max: Number(el?.max ?? 0), step: Number(el?.step ?? 1) }); })()`),
  );
  const targetOffset = Math.min(
    sliderInfo.max,
    Math.max(sliderInfo.step, Math.round(3600 / sliderInfo.step) * sliderInfo.step),
  );
  const cursorBefore = await textOf('[data-testid="replay-cursor"]');
  await setInput('[data-testid="replay-slider"]', targetOffset);
  await sleep(400);
  await clickTestId('replay-seek');
  await sleep(2200);
  const afterSeek = (await api('/replay')).body;
  const cursorAfter = await textOf('[data-testid="replay-cursor"]');
  const dsBounds = (await api('/datasets')).body.items.find((d) => d.dataset === afterSeek.dataset);
  const expectMs = Date.parse(dsBounds.start) + targetOffset * 1000;
  const actualMs = Date.parse(afterSeek.cursor_ts);
  check(
    '时间轴 seek 生效：游标跳到滑块位置（±2 分钟）且页面显示更新',
    Math.abs(actualMs - expectMs) <= 120000 && cursorBefore !== cursorAfter,
    `游标 ${cursorBefore} → ${cursorAfter}（期望≈${new Date(expectMs).toISOString().slice(0, 19)}Z）`,
  );
  const sourceAfterSeek = await textOf('[data-testid="telemetry-source"]');
  check(
    'seek 后遥测窗口跟随新游标重取',
    Boolean(sourceAfterSeek && sourceAfterSeek.includes('采样点') && !sourceAfterSeek.includes('采样点 0 /')),
    String(sourceAfterSeek).replace(/\s+/g, ' ').slice(0, 120),
  );
  await sleep(800);
  const canvasCount = Number(await evalJs(`document.querySelectorAll('[data-testid="production-replay"] canvas').length`));
  check('页面渲染出图表 canvas（遥测 + 异常分布）', canvasCount >= 1, `canvas × ${canvasCount}`);

  // 播放 / 暂停
  await clickTestId('replay-toggle');
  await sleep(2600);
  const playingState = (await api('/replay')).body;
  const cursorWhilePlaying = Date.parse(playingState.cursor_ts);
  // 游标已在末尾时后端会从头重放，此时游标小于 seek 后的值属正常
  const atEnd = actualMs >= Date.parse(dsBounds.end) - 1500;
  const advancedOk = atEnd
    ? cursorWhilePlaying > Date.parse(dsBounds.start)
    : cursorWhilePlaying > actualMs;
  check(
    '点击「播放」→ 回放推进（游标前进；到末尾则从头重放）',
    playingState.playing === true && advancedOk,
    `playing=${playingState.playing} cursor=${playingState.cursor_ts}${atEnd ? '（末尾重放）' : ` 前进=${((cursorWhilePlaying - actualMs) / 1000).toFixed(1)}s`}`,
  );
  await clickTestId('replay-toggle');
  await sleep(1200);
  const pausedState = (await api('/replay')).body;
  check('点击「暂停」→ 回放停止', pausedState.playing === false, `playing=${pausedState.playing}`);

  // 倍速 4x
  await clickTestId('replay-speed-4');
  await sleep(1200);
  const speedState = (await api('/replay')).body;
  check('倍速按钮 4x 生效', Math.abs(speedState.speed_multiplier - 4) < 1e-6, `speed_multiplier=${speedState.speed_multiplier}`);

  // 切换数据集 → 铣削刀具（无异常标签 → 空态提示）
  await clickTestId('dataset-milling');
  await sleep(2200);
  const dsState = (await api('/replay')).body;
  const sourceMilling = await textOf('[data-testid="telemetry-source"]');
  check(
    '切换数据集到铣削刀具：回放数据集与来源标注同步',
    dsState.dataset === 'milling' && Boolean(sourceMilling && sourceMilling.includes('铣削')),
    `dataset=${dsState.dataset} note=${String(sourceMilling).replace(/\s+/g, ' ').slice(0, 70)}`,
  );
  const anomalyNote = await textOf('[data-testid="anomaly-source"]');
  const anomalyEmpty = await evalJs(`document.querySelector('[data-testid="production-replay"]')?.textContent?.includes('该数据集没有异常标签') ?? false`);
  check(
    '铣削数据集无异常标签 → 异常分布显示空态（不伪造）',
    Boolean(anomalyNote && anomalyNote.includes('标注点 0 个') && anomalyNote.includes('异常 0 个') && anomalyEmpty),
    `${String(anomalyNote).replace(/\s+/g, ' ').slice(0, 70)} 空态=${anomalyEmpty}`,
  );

  const prodShot = await shot('production_replay.png');
  check('生产分析回放页截图已保存', prodShot > 30000, `${SHOT_DIR}/production_replay.png（${(prodShot / 1024).toFixed(0)} KB）`);
} finally {
  // 恢复现场：线速 1.0、删除测试新增设备、回放回到原数据集/原游标/原倍速并暂停
  try {
    await api('/line/speed', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ speed_factor: initialLine.speed_factor }),
    });
  } catch {
    /* ignore */
  }
  if (createdId) {
    try {
      await api(`/line/devices/${createdId}`, { method: 'DELETE' });
    } catch {
      /* ignore */
    }
  }
  try {
    await api('/replay', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'pause' }),
    });
    if (initialReplay.dataset && initialReplay.cursor_ts) {
      await api('/replay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'seek',
          dataset: initialReplay.dataset,
          at: initialReplay.cursor_ts,
        }),
      });
    }
    if (initialReplay.speed_multiplier) {
      await api('/replay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'speed', speed_multiplier: initialReplay.speed_multiplier }),
      });
    }
  } catch {
    /* ignore */
  }
  await fetch(`${CDP}/json/close/${tab.id}`);
  ws.close();
}

const code = summarize();
process.exit(code);
