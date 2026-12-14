"""Record the existing Linux display. Never send browser input or paint a view."""
import hashlib
import json
import math
import os
import re
import signal
import subprocess
import sys
import time
from pathlib import Path


FPS = 15


def launch(argv, log):
    with log.open("wb") as output:
        return subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=output, stderr=output, start_new_session=True)


def wait_for(check, log, process=None):
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        if process is not None and process.poll() is not None:
            break
        if check():
            return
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
    # A bounded bitrate leaves room for logs on older hosted runners. A large
    # buffer lets screen changes use more bits than the surrounding idle frames.
    process = launch(["ffmpeg", "-nostdin", "-hide_banner", "-nostats", "-progress", "pipe:1",
                      "-stats_period", "0.2", "-y", "-f", "x11grab", "-framerate", str(FPS), "-i", display,
                      "-an", "-vf", "blackdetect=d=0.1:pic_th=0.999:pix_th=0.02",
                      "-c:v", "libx264", "-threads", "2", "-preset", "veryfast", "-tune", "zerolatency",
                      "-crf", "19", "-maxrate", "560k", "-bufsize", "6M",
                      "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(root / "desktop.mp4")], log)
    try:
        # A non-empty file can be just the MP4 header. Wait for an encoded frame.
        wait_for(lambda: re.search(r"^frame= *[1-9]", log.read_text(errors="replace"), re.M), log, process)
        (root / "capture.json").write_text(json.dumps({"pid": process.pid, "ready": time.monotonic()}))
    except BaseException:
        if process.poll() is None:
            process.terminate()
        raise


def measure(movie, elapsed, log):
    # Read the packet table after finalization. Counting packets is much cheaper
    # than decoding every frame a second time in a time-limited VM.
    probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-count_packets",
                            "-show_entries", "stream=codec_name,width,height,duration,nb_frames,nb_read_packets",
                            "-of", "json", str(movie)], capture_output=True, text=True, check=True, timeout=10)
    streams = json.loads(probe.stdout)["streams"]
    if probe.stderr or not streams or streams[0]["codec_name"] != "h264":
        raise RuntimeError("No readable H.264 desktop stream")
    stream = streams[0]
    frames, duration = int(stream["nb_frames"]), float(stream["duration"])
    if frames < 1 or frames != int(stream["nb_read_packets"]) or not math.isfinite(duration) or duration <= 0:
        raise RuntimeError("Incomplete desktop recording")
    dark = re.search(r"black_start:0(?:\.0+)? .*?black_duration:([\d.]+)", log)
    checksum = hashlib.sha256()
    with movie.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            checksum.update(chunk)
    return {"bytes": movie.stat().st_size, "sha256": checksum.hexdigest(), "frames": frames,
            "width": stream["width"], "height": stream["height"], "duration_seconds": duration,
            "capture_seconds": round(elapsed, 3),
            "black_display": bool(dark and float(dark.group(1)) >= duration - 1.5 / FPS)}


def stop(root):
    state = json.loads((root / "capture.json").read_text())
    pid = state["pid"]
    movie = root / "desktop.mp4"
    log = root / "ffmpeg.log"
    # Leave time for the final display refresh before closing the encoder.
    time.sleep(2 / FPS)
    elapsed = time.monotonic() - state["ready"]
    # Never signal another process if the encoder exited and its PID was reused.
    if os.fsencode(movie) not in Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0"):
        raise RuntimeError("Desktop encoder exited before the last invocation")
    os.kill(pid, signal.SIGINT)
    wait_for(lambda: "progress=end" in log.read_text(errors="replace"), log)
    return measure(movie, elapsed, log.read_text(errors="replace"))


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
        print(json.dumps(stop(root)))
    else:
        raise ValueError(f"unknown recorder action: {action}")
