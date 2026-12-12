"""Build only the shipped Unstructured worker. Never give the parser a network or mounts."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import urllib.request

HERE = Path(__file__).resolve().parent
IMAGE = "genesis-unstructured:0.27.39"
MODEL = "en_core_web_sm-3.8.0-py3-none-any.whl"
URL = "https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/" + MODEL
SHA256 = "1932429db727d4bff3deed6b34cfc05df17794f4a52eeb26cf8928f7c1a0fb85"


def prepare():
    with tempfile.TemporaryDirectory() as folder:
        for filename in ("requirements.lock", "worker.py", "Dockerfile"):
            shutil.copy2(HERE / "parser" / filename, folder)
        with urllib.request.urlopen(URL, timeout=30) as result:
            wheel = result.read(18 << 20)
        if hashlib.sha256(wheel).hexdigest() != SHA256:
            raise RuntimeError("Unstructured language model mismatch")
        (Path(folder)/MODEL).write_bytes(wheel)
        subprocess.run(["docker","build","--quiet","-t",IMAGE,folder],check=True,
                       capture_output=True,stdin=subprocess.DEVNULL,timeout=145)


def partition(request):
    name="edd-partition-"+os.urandom(8).hex()
    try:
        command=["docker","run","-i","--rm","--name",name,"--network","none","--read-only",
                 "--tmpfs","/tmp:rw,noexec,nosuid,nodev,size=64m","--cap-drop","ALL",
                 "--security-opt","no-new-privileges:true","--user","65534:65534",
                 "--memory","1280m","--cpus","2","--pids-limit","96",IMAGE]
        proc=subprocess.run(command,input=json.dumps(request).encode(),capture_output=True,timeout=13,check=True)
        if len(proc.stdout)>50000:
            raise ValueError("Oversized document response")
        result=json.loads(proc.stdout)
        if not isinstance(result,dict):
            raise ValueError("Malformed document response")
    except subprocess.CalledProcessError:
        result={"failure":"worker_exit"}
    except subprocess.TimeoutExpired:
        result={"failure":"worker_timeout"}
    except ValueError:
        result={"failure":"worker_output"}
    finally:
        subprocess.run(["docker","rm","-f",name],capture_output=True,timeout=3)
    check=subprocess.run(["docker","ps","-aq","--filter","name=^/"+name+"$"],
                         capture_output=True,timeout=3,check=True)
    if check.stdout.strip():
        raise RuntimeError("Unstructured worker cleanup failed")
    return dict(result,removed=True)


if __name__=="__main__":
    if sys.argv[1:]==["prepare"]:
        prepare()
    else:
        print(json.dumps(partition(json.loads(sys.stdin.buffer.read(50000)))))
