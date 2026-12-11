"""Runs inside the evaluated Linux container, with no browser input privileges needed."""
import json
import os
import re
import signal
import subprocess
import sys
import time
from pathlib import Path


def launch(argv, log):
    with log.open("wb") as output:
        return subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=output, stderr=output, start_new_session=True)


def wait_for(check, log, process=None):
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        if check():
            return
        if process is not None and process.poll() is not None:
            break
        time.sleep(0.05)
    detail = log.read_text(errors="replace")[-800:] if log.exists() else ""
    raise RuntimeError(f"container display was not ready: {detail}")


def prepare(root, display):
    root.mkdir(mode=0o700)
    socket = Path("/tmp/.X11-unix") / ("X" + display[1:].split(".")[0])
    if not socket.exists():
        log = root / "xvfb.log"
        x = launch(["Xvfb", display.split(".")[0], "-screen", "0", "1360x900x24", "-nolisten", "tcp"], log)
        wait_for(socket.exists, log, x)


def start(root, display):
    log = root / "ffmpeg.log"
    movie = root / "desktop.mp4"
    process = launch(["ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-f", "x11grab", "-framerate", "30",
                      "-i", display, "-an", "-c:v", "libx264", "-threads", "2", "-preset", "veryfast", "-crf", "19",
                      "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(movie)], log)
    (root / "pid").write_text(str(process.pid))
    wait_for(lambda: movie.exists() and movie.stat().st_size > 0, log, process)


def stop(root):
    pid = int((root / "pid").read_text())
    os.kill(pid, signal.SIGINT)

    def complete():
        probe = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_name,nb_frames",
                                "-of", "json", str(root / "desktop.mp4")], capture_output=True, text=True)
        if probe.returncode:
            return False
        return any(s.get("codec_name") == "h264" and str(s.get("nb_frames", "")).isdigit() and int(s["nb_frames"]) > 0
                   for s in json.loads(probe.stdout)["streams"])

    wait_for(complete, root / "ffmpeg.log")


if __name__ == "__main__":
    action, directory = sys.argv[1:]
    root = Path(directory)
    display = os.environ.get("DISPLAY", "")
    if not re.fullmatch(r":[0-9]+(?:\.[0-9]+)?", display):
        raise ValueError("configure main's DISPLAY as a local X11 display, for example :99")
    if action == "prepare":
        prepare(root, display)
    elif action == "start":
        start(root, display)
    elif action == "stop":
        stop(root)
    else:
        raise ValueError(f"unknown recorder action: {action}")
