"""本地服务启动器：一键起后端 + 模拟器（幂等，防沙箱命令双执行起两份）。

背景：本环境会偶发把后台命令执行两遍，直接 `python -m uvicorn ... &` 会起
两份 uvicorn 和两份模拟器；杀掉重复实例又会把整组进程一起带走，导致服务全灭。
这里用「锁文件 + 端口探测」做幂等：已有存活实例就直接退出，第二遍执行不做事。

用法（仓库根目录，后台任务）：
    .venv/Scripts/python.exe scripts/v2/run_services.py
只起后端：
    .venv/Scripts/python.exe scripts/v2/run_services.py --no-simulator

说明：本轮 V2 开发期后端与模拟器仍用于旧页面；V2 的 P4 会把数据页切到真实数据回放。
"""

from __future__ import annotations

import argparse
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parents[2]
LOG_DIR = BASE_DIR / "output" / "logs"
LOCK_PATH = BASE_DIR / "output" / ".services.lock"


def port_open(port: int, host: str = "127.0.0.1") -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.5)
        return sock.connect_ex((host, port)) == 0


def pid_alive(pid: int) -> bool:
    try:
        out = subprocess.run(
            ["tasklist", "/FI", f"PID eq {pid}", "/NH"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="ignore",
        ).stdout or ""
    except OSError:
        return False
    return str(pid) in out


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--no-simulator", action="store_true")
    args = parser.parse_args()

    LOG_DIR.mkdir(parents=True, exist_ok=True)

    # 幂等守卫：锁里的 pid 还活着 → 另一个实例在启动或已运行，等端口就绪后退出。
    # 不能直接删锁：双执行时第二份会在第一份还没绑定端口前抢跑，导致起两份服务。
    if LOCK_PATH.exists():
        try:
            old_pid = int(LOCK_PATH.read_text(encoding="utf-8").strip() or 0)
        except ValueError:
            old_pid = 0
        if old_pid and pid_alive(old_pid):
            for _ in range(30):
                if port_open(8000):
                    print(f"[services] 已有实例在运行（pid={old_pid}），本次不重复启动", flush=True)
                    return
                time.sleep(1)
            print("[services] 锁存在但 8000 迟迟未起来，按陈旧锁处理", flush=True)
        LOCK_PATH.unlink(missing_ok=True)
    if port_open(8000):
        print("[services] 8000 端口已被占用，假定后端已在运行，本次退出", flush=True)
        return

    fd = os.open(LOCK_PATH, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    os.write(fd, str(os.getpid()).encode())
    os.close(fd)

    procs: list[subprocess.Popen] = []
    try:
        uvicorn_log = open(LOG_DIR / "uvicorn_live.log", "ab", buffering=0)
        procs.append(
            subprocess.Popen(
                [sys.executable, "-m", "uvicorn", "app.main:app", "--port", "8000"],
                cwd=BASE_DIR,
                stdout=uvicorn_log,
                stderr=subprocess.STDOUT,
            )
        )
        for _ in range(30):
            if port_open(8000):
                break
            time.sleep(1)
        print(f"[services] 后端就绪 port_open(8000)={port_open(8000)}", flush=True)

        if not args.no_simulator:
            sim_log = open(LOG_DIR / "sim_live.log", "ab", buffering=0)
            procs.append(
                subprocess.Popen(
                    [sys.executable, "-m", "data_pipeline.simulator"],
                    cwd=BASE_DIR,
                    stdout=sim_log,
                    stderr=subprocess.STDOUT,
                )
            )
            print("[services] 模拟器已启动", flush=True)

        while all(p.poll() is None for p in procs):
            time.sleep(5)
        print("[services] 有子进程退出，收尾", flush=True)
    finally:
        for p in procs:
            if p.poll() is None:
                p.terminate()
        LOCK_PATH.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
