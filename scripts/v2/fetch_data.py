"""V2 原始数据集下载脚本（docs/spec_v2.md §3.3）。

只负责把原始文件放到 data/v2/raw/（已 gitignore）；解析入库走 data_pipeline/v2/ingest.py。

用法（仓库根目录）：
    .venv/Scripts/python.exe scripts/v2/fetch_data.py all
    .venv/Scripts/python.exe scripts/v2/fetch_data.py skab

数据源（2026-12-31 实测可下）：
- SKAB    : https://github.com/waico/SKAB  （浅克隆，约 18MB）
- Milling : https://data.nasa.gov/docs/legacy/mill.zip（15.1MB，sha256 见下）
- PHM2012 : https://github.com/wkzs111/phm-ieee-2012-data-challenge-dataset
            仓库 4.2 万个文件（2GB+），用 partial clone + sparse-checkout
            用 sparse-checkout 拉 Learning_set 全部 6 个轴承（Bearing1_1/1_2/2_1/2_2/3_1/3_2，RUL 训练用）

注意：本机访问 GitHub HTTPS 偶发 502，git 操作已做重试；仍失败时可把远程
地址换成 git@github.com:...（SSH 实测稳定）。
"""

from __future__ import annotations

import hashlib
import shutil
import subprocess
import sys
import time
import urllib.request
import zipfile
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parents[2]
RAW = BASE_DIR / "data" / "v2" / "raw"

SKAB_REPO = "https://github.com/waico/SKAB.git"
MILLING_URL = "https://data.nasa.gov/docs/legacy/mill.zip"
MILLING_SHA256 = "de9c8685cb0e07b4f39459dc282b49192a3ad660e9577ff99b68dc9994e35d27"
PHM_REPO_HTTPS = "https://github.com/wkzs111/phm-ieee-2012-data-challenge-dataset.git"
PHM_REPO_SSH = "git@github.com:wkzs111/phm-ieee-2012-data-challenge-dataset.git"
PHM_BEARINGS = [
    "Learning_set/Bearing1_1",
    "Learning_set/Bearing1_2",
    "Learning_set/Bearing2_1",
    "Learning_set/Bearing2_2",
    "Learning_set/Bearing3_1",
    "Learning_set/Bearing3_2",
]


def _run(cmd: list[str], cwd: Path | None = None, retries: int = 3) -> None:
    for attempt in range(1, retries + 1):
        print(f"$ {' '.join(cmd)} (try {attempt}/{retries})", flush=True)
        result = subprocess.run(cmd, cwd=cwd)
        if result.returncode == 0:
            return
        time.sleep(3)
    raise SystemExit(f"命令失败：{' '.join(cmd)}")


def fetch_skab() -> None:
    target = RAW / "skab"
    if (target / "data" / "other").exists():
        print("[skab] 已存在，跳过")
        return
    if target.exists():
        shutil.rmtree(target)
    _run(["git", "clone", "--depth", "1", SKAB_REPO, str(target)])
    print("[skab] 完成")


def fetch_milling() -> None:
    target = RAW / "milling"
    if (target / "mill.mat").exists():
        print("[milling] 已存在，跳过")
        return
    target.mkdir(parents=True, exist_ok=True)
    zip_path = RAW / "mill.zip"
    if not zip_path.exists() or hashlib.sha256(zip_path.read_bytes()).hexdigest() != MILLING_SHA256:
        for attempt in range(1, 4):
            print(f"[milling] 下载 mill.zip (try {attempt}/3)", flush=True)
            try:
                urllib.request.urlretrieve(MILLING_URL, zip_path)
                break
            except Exception as exc:  # noqa: BLE001
                print("  下载失败：", exc)
                time.sleep(3)
        else:
            raise SystemExit("mill.zip 下载失败，请手动放入 data/v2/raw/mill.zip")
    digest = hashlib.sha256(zip_path.read_bytes()).hexdigest()
    if digest != MILLING_SHA256:
        raise SystemExit(f"mill.zip sha256 不匹配：{digest}")
    with zipfile.ZipFile(zip_path) as zf:
        zf.extractall(target)
    print("[milling] 完成 ->", target / "mill.mat")


def fetch_phm2012() -> None:
    target = RAW / "phm2012"
    if target.exists() and list(target.glob("Learning_set/*/acc_*.csv")):
        print("[phm2012] 已存在，跳过")
        return
    if target.exists():
        shutil.rmtree(target)
    try:
        _run(["git", "clone", "--depth", "1", "--filter=blob:none", "--no-checkout", PHM_REPO_HTTPS, str(target)])
    except SystemExit:
        print("[phm2012] HTTPS 失败，改走 SSH")
        _run(["git", "clone", "--depth", "1", "--filter=blob:none", "--no-checkout", PHM_REPO_SSH, str(target)])
    _run(["git", "sparse-checkout", "init", "--cone"], cwd=target)
    _run(["git", "sparse-checkout", "set", *PHM_BEARINGS], cwd=target)
    branch = subprocess.run(
        ["git", "symbolic-ref", "--short", "HEAD"], cwd=target, capture_output=True, text=True
    ).stdout.strip() or "master"
    _run(["git", "checkout", branch], cwd=target, retries=5)
    n = len(list(target.glob("Learning_set/*/acc_*.csv")))
    print(f"[phm2012] 完成，{n} 个 acc 文件")


def main() -> None:
    choice = sys.argv[1] if len(sys.argv) > 1 else "all"
    RAW.mkdir(parents=True, exist_ok=True)
    if choice in ("skab", "all"):
        fetch_skab()
    if choice in ("milling", "all"):
        fetch_milling()
    if choice in ("phm2012", "all"):
        fetch_phm2012()


if __name__ == "__main__":
    main()
