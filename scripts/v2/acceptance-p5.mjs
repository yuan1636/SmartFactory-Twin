/**
 * P5 模型分析验收（docs/spec_v2.md §8 / §9）。
 *
 * 前置：后端 8000 与前端 5173 在跑，Chrome 已开 remote-debugging-port=9222。
 * 用法：node scripts/v2/acceptance-p5.mjs [截图目录，默认 output/p5]
 *
 * 判据：
 *  1. /api/v2/ml/models 返回 7 个模型（3 任务各 1 个主模型），且指标与 artifacts/v2/eval_report.json 一致；
 *  2. /api/v2/ml/{forecast,anomaly,rul} 返回结构正确、点数受 limit 约束；
 *  3. /analysis 页三个 tab 都能打开，表格里渲染的指标数字与接口返回逐一相等（页面每个数字可追溯）；
 *  4. 每个 tab 有图（canvas）、有数据来源标注（数据集 / 设备 / 模型 / 接口路径）与「模型推算」字样；
 *  5. 截图存 output/p5/analysis_{forecast,anomaly,rul}.png。
 *
 * 只读验收：不改任何库内状态。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { CDP, Session, sleep, check, summarize } from '../lib/cdp.mjs';

const API = 'http://127.0.0.1:8000/api/v2';
const WEB = 'http://127.0.0.1:5173';
const SHOT_DIR = process.argv[2] ?? 'output/p5';
const REPORT = 'artifacts/v2/eval_report.json';
mkdirSync(SHOT_DIR, { recursive: true });

const api = async (path) => {
  const res = await fetch(`${API}${path}`);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};
const f = (v, d) => Number(v).toFixed(d);

const tab = await (await fetch(`${CDP}/json/new?about:blank`, { method: 'PUT' })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
const session = new Session(ws);
await session.send('Page.enable');
await session.send('Runtime.enable');
await session.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

const evalJs = (expr) => session.evaluate(expr);
const textOf = async (sel) => evalJs(`document.querySelector(${JSON.stringify(sel)})?.textContent?.trim() ?? null`);
const click = (testid) => evalJs(`(() => { const el = document.querySelector('[data-testid="${testid}"]'); if (!el) return false; el.click(); return true; })()`);

async function waitFor(expr, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await evalJs(expr)) return true;
    } catch {
      /* 跳转中 */
    }
    await sleep(500);
  }
  return false;
}

async function shot(file) {
  const res = await session.send('Page.captureScreenshot', { format: 'png' });
  const buf = Buffer.from(res.data, 'base64');
  writeFileSync(`${SHOT_DIR}/${file}`, buf);
  return buf.length;
}

try {
  // ---------- 1) 接口契约 ----------
  const models = (await api('/ml/models')).body;
  const byId = Object.fromEntries(models.items.map((m) => [m.model_id, m]));
  check(
    'GET /api/v2/ml/models：7 个模型、三任务各 1 个主模型',
    models.items.length === 7 &&
      ['v2_forecast_patchtst', 'v2_forecast_lstm', 'v2_forecast_naive', 'v2_anomaly_lstmae', 'v2_anomaly_isoforest', 'v2_rul_cnnlstm', 'v2_rul_xgboost'].every((id) => byId[id]) &&
      ['forecast', 'anomaly', 'rul'].every((t) => models.by_task[t].filter((m) => m.metrics.is_main).length === 1),
    `models=${models.items.length} forecast主=${models.by_task.forecast.find((m) => m.metrics.is_main)?.model_id} anomaly主=${models.by_task.anomaly.find((m) => m.metrics.is_main)?.model_id} rul主=${models.by_task.rul.find((m) => m.metrics.is_main)?.model_id}`,
  );

  if (existsSync(REPORT)) {
    const report = JSON.parse(readFileSync(REPORT, 'utf-8'));
    const sameFc = byId.v2_forecast_patchtst.metrics.overall_mae === report.tasks.forecast.models.patchtst.overall_mae;
    const sameAn = byId.v2_anomaly_lstmae.metrics.pr_auc === report.tasks.anomaly.models.lstmae.pr_auc;
    const sameRu = byId.v2_rul_cnnlstm.metrics.rmse_steps === report.tasks.rul.models.cnnlstm.rmse_steps;
    check(
      '接口指标与 artifacts/v2/eval_report.json 完全一致（可追溯）',
      sameFc && sameAn && sameRu,
      `forecast.overall_mae=${byId.v2_forecast_patchtst.metrics.overall_mae} anomaly.pr_auc=${byId.v2_anomaly_lstmae.metrics.pr_auc} rul.rmse=${byId.v2_rul_cnnlstm.metrics.rmse_steps}`,
    );
  } else {
    check('eval_report.json 存在', false, `${REPORT} 缺失`);
  }

  const fcApi = (await api('/ml/forecast?device_id=CONV-01')).body;
  check(
    'GET /api/v2/ml/forecast：3 个模型序列、每模型 80 个 h=24 抽样点',
    fcApi.series.length === 3 && fcApi.series.every((s) => s.points.length === 80 && s.points[0].horizon_step === 24),
    `series=${fcApi.series.map((s) => `${s.model_id}:${s.points.length}`).join(', ')}`,
  );
  const anApi = (await api('/ml/anomaly?device_id=CONV-01&limit=300')).body;
  check(
    'GET /api/v2/ml/anomaly：主模型分数受 limit 约束（≤300）',
    anApi.model_id === 'v2_anomaly_lstmae' && anApi.count <= 300 && anApi.total > 20000 && anApi.points.length === anApi.count,
    `total=${anApi.total} count=${anApi.count} step=${anApi.downsample_step}`,
  );
  const ruApi = (await api('/ml/rul?device_id=AIR-01')).body;
  check(
    'GET /api/v2/ml/rul：两条 RUL 曲线（主 + 基线），测试轴承 Bearing3_1',
    ruApi.curves.length === 2 && ruApi.curves.every((c) => c.bearing === 'Bearing3_1' && c.points.length > 30),
    `curves=${ruApi.curves.map((c) => `${c.model_id}:${c.points.length}`).join(', ')}`,
  );

  // ---------- 2) 页面 ----------
  await evalJs(`location.href = '${WEB}/analysis'`);
  await sleep(3500);
  const ready = await waitFor(`Boolean(document.querySelector('[data-testid="panel-forecast"]')) && Boolean(document.querySelector('[data-testid="forecast-row-v2_forecast_patchtst"]'))`, 20000);
  check('/analysis 页面加载并渲染预测 tab', ready, ready ? 'ok' : '20s 内未渲染');

  const title = await evalJs(`document.querySelector('.top-bar__title')?.textContent ?? ''`);
  const nav = JSON.parse(await evalJs(`JSON.stringify([...document.querySelectorAll('.side-nav__item')].map((a) => a.textContent.trim()))`));
  check('标题与导航：模型分析 / V2 五项', title.includes('模型分析') && nav.length === 5 && nav.includes('模型分析'), `title=${title} nav=[${nav.join(' / ')}]`);

  const summary = await textOf('[data-testid="model-registry-summary"]');
  check(
    '页头显示模型注册数量与最近训练时间',
    Boolean(summary && summary.includes('已注册模型 7 个') && summary.includes('eval_report.json')),
    String(summary).slice(0, 80),
  );

  // --- 预测 tab 数字追溯 ---
  let fcOk = true;
  const fcDetail = [];
  for (const m of fcApi.models) {
    const row = await textOf(`[data-testid="forecast-row-${m.model_id}"]`);
    const mt = m.metrics;
    const need = [f(mt.overall_mae, 4), f(mt.overall_rmse, 4), f(mt.per_channel.temperature.mae, 4), f(mt.per_channel.vibration.mae, 4), f(mt.per_channel.current.mae, 4)];
    const missing = need.filter((x) => !row || !row.includes(x));
    if (missing.length) {
      fcOk = false;
      fcDetail.push(`${m.model_id} 缺 ${missing.join('/')}`);
    }
  }
  check('预测表格 3 行数字与 /api/v2/ml/forecast 返回逐一相等', fcOk, fcOk ? 'PatchTST/LSTM/naive 的 MAE、RMSE、三通道 MAE 全部命中' : fcDetail.join('; '));

  const fcSource = await textOf('[data-testid="forecast-source"]');
  check(
    '预测图标注数据来源 / 设备 / 模型 / 接口',
    Boolean(fcSource && fcSource.includes('数据来源') && fcSource.includes('CONV-01') && fcSource.includes('/api/v2/ml/forecast') && fcSource.includes('v2_forecast_patchtst')),
    String(fcSource).slice(0, 110),
  );
  const fcCanvas = Number(await evalJs(`document.querySelectorAll('[data-testid="panel-forecast"] canvas').length`));
  check('预测 tab 渲染出图表', fcCanvas >= 1, `canvas × ${fcCanvas}`);
  await click('channel-vibration');
  await sleep(700);
  const fcCanvas2 = Number(await evalJs(`document.querySelectorAll('[data-testid="panel-forecast"] canvas').length`));
  check('切换通道按钮后图表仍在（无崩溃）', fcCanvas2 >= 1 && Boolean(await textOf('[data-testid="forecast-table"]')), `canvas × ${fcCanvas2}`);
  const fcShot = await shot('analysis_forecast.png');
  check('预测 tab 截图已保存', fcShot > 30000, `${SHOT_DIR}/analysis_forecast.png（${(fcShot / 1024).toFixed(0)} KB）`);

  // --- 异常 tab ---
  await click('tab-anomaly');
  const anReady = await waitFor(`Boolean(document.querySelector('[data-testid="panel-anomaly"]')) && Boolean(document.querySelector('[data-testid="anomaly-row-v2_anomaly_lstmae"]'))`, 10000);
  check('切换到异常检测 tab', anReady, 'ok');
  let anOk = true;
  const anDetail = [];
  for (const m of anApi.models) {
    const row = await textOf(`[data-testid="anomaly-row-${m.model_id}"]`);
    const mt = m.metrics;
    const need = [f(mt.pr_auc, 4), f(mt.precision, 3), f(mt.recall, 3), f(mt.f1, 3), f(mt.threshold, 5)];
    const missing = need.filter((x) => !row || !row.includes(x));
    if (missing.length) {
      anOk = false;
      anDetail.push(`${m.model_id} 缺 ${missing.join('/')}`);
    }
  }
  check('异常表格 2 行数字与 /api/v2/ml/models 返回逐一相等', anOk, anOk ? `LSTM-AE PR-AUC=${f(byId.v2_anomaly_lstmae.metrics.pr_auc, 4)} · IF=${f(byId.v2_anomaly_isoforest.metrics.pr_auc, 4)}` : anDetail.join('; '));
  const anSource = await textOf('[data-testid="anomaly-source"]');
  check(
    '异常图标注数据来源 / 模型 / 接口，并写明真实标签',
    Boolean(anSource && anSource.includes('SKAB') && anSource.includes('v2_anomaly_lstmae') && anSource.includes('/api/v2/ml/anomaly') && anSource.includes('标注点')),
    String(anSource).slice(0, 110),
  );
  const anCanvas = Number(await evalJs(`document.querySelectorAll('[data-testid="panel-anomaly"] canvas').length`));
  check('异常 tab 渲染出分数曲线图', anCanvas >= 1, `canvas × ${anCanvas}`);
  const anShot = await shot('analysis_anomaly.png');
  check('异常 tab 截图已保存', anShot > 30000, `${SHOT_DIR}/analysis_anomaly.png（${(anShot / 1024).toFixed(0)} KB）`);

  // --- 寿命 tab ---
  await click('tab-rul');
  const ruReady = await waitFor(`Boolean(document.querySelector('[data-testid="panel-rul"]')) && Boolean(document.querySelector('[data-testid="rul-row-v2_rul_cnnlstm"]'))`, 10000);
  check('切换到剩余寿命 tab', ruReady, 'ok');
  let ruOk = true;
  const ruDetail = [];
  for (const m of ruApi.models) {
    const row = await textOf(`[data-testid="rul-row-${m.model_id}"]`);
    const mt = m.metrics;
    const need = [f(mt.rmse_steps, 1), f(mt.mae_steps, 1), f(mt.phm_score_mean, 1), f(mt.phm_score_min, 1)];
    const missing = need.filter((x) => !row || !row.includes(x));
    if (missing.length) {
      ruOk = false;
      ruDetail.push(`${m.model_id} 缺 ${missing.join('/')}`);
    }
  }
  check('寿命表格 2 行数字与 /api/v2/ml/models 返回逐一相等', ruOk, ruOk ? `CNN-LSTM RMSE=${f(byId.v2_rul_cnnlstm.metrics.rmse_steps, 1)} · XGBoost=${f(byId.v2_rul_xgboost.metrics.rmse_steps, 1)}` : ruDetail.join('; '));
  const ruSource = await textOf('[data-testid="rul-source"]');
  check(
    '寿命图标注数据来源（PHM 2012）/ 测试轴承 / 接口',
    Boolean(ruSource && ruSource.includes('PHM 2012') && ruSource.includes('Bearing3_1') && ruSource.includes('/api/v2/ml/rul')),
    String(ruSource).slice(0, 110),
  );
  const ruCanvas = Number(await evalJs(`document.querySelectorAll('[data-testid="panel-rul"] canvas').length`));
  check('寿命 tab 渲染出 RUL 曲线图', ruCanvas >= 1, `canvas × ${ruCanvas}`);
  const modelTag = await evalJs(`document.body.textContent.includes('模型推算')`);
  check('页面出现「模型推算」标注（不冒充实测）', Boolean(modelTag), String(modelTag));
  const ruShot = await shot('analysis_rul.png');
  check('寿命 tab 截图已保存', ruShot > 30000, `${SHOT_DIR}/analysis_rul.png（${(ruShot / 1024).toFixed(0)} KB）`);
} finally {
  await fetch(`${CDP}/json/close/${tab.id}`);
  ws.close();
}

const code = summarize();
process.exit(code);
