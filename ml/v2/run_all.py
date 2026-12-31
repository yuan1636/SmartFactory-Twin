"""P5 入口：跑完三类模型训练/评估 → 写 artifacts/v2/eval_report.json 并注册到 v2_model_versions。

用法：
    python -m ml.v2.run_all            # 三类全跑
    python -m ml.v2.run_all forecast   # 只跑某一类（调试用；不覆盖 eval_report.json）
"""

from __future__ import annotations

import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from app.db import SessionLocal

REPORT_PATH = Path("artifacts/v2/eval_report.json")


def main() -> None:
    only = sys.argv[1] if len(sys.argv) > 1 else None
    from ml.v2.anomaly.train import train_and_eval as run_anomaly
    from ml.v2.forecast.train import train_and_eval as run_forecast
    from ml.v2.rul.train import train_and_eval as run_rul

    runners = [("forecast", run_forecast), ("anomaly", run_anomaly), ("rul", run_rul)]
    if only:
        runners = [r for r in runners if r[0] == only]
        if not runners:
            raise SystemExit(f"未知任务 {only}，可选：forecast / anomaly / rul")

    db = SessionLocal()
    report: dict = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "spec": "docs/spec_v2.md §8",
        "tasks": {},
    }
    try:
        for name, fn in runners:
            t0 = time.time()
            print(f"===== {name} =====", flush=True)
            report["tasks"][name] = fn(db)
            db.commit()
            print(f"===== {name} done in {time.time() - t0:.1f}s =====", flush=True)
    finally:
        db.close()

    if only:
        print("单任务调试运行，不写 eval_report.json")
        return

    REPORT_PATH.parent.mkdir(parents=True, exist_ok=True)
    REPORT_PATH.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print("eval report written:", REPORT_PATH)


if __name__ == "__main__":
    main()
