FROM python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64
ENV PYTHONDONTWRITEBYTECODE=1 OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 NUMBA_DISABLE_JIT=1 HOME=/tmp XDG_CACHE_HOME=/tmp/cache UNSTRUCTURED_DISABLE_NOTICE=1 DO_NOT_TRACK=true SCARF_NO_ANALYTICS=true
RUN apt-get update -qq && apt-get install -y --no-install-recommends libmagic1 libgomp1 && rm -rf /var/lib/apt/lists/*
COPY requirements.lock /requirements.lock
RUN python -m pip install --no-cache-dir uv==0.9.10 && uv pip install --no-cache --system --require-hashes -r /requirements.lock
COPY en_core_web_sm-3.8.0-py3-none-any.whl /model/en_core_web_sm-3.8.0-py3-none-any.whl
RUN uv pip install --no-cache --system --no-deps /model/en_core_web_sm-3.8.0-py3-none-any.whl
COPY --chmod=0444 worker.py /worker.py
USER 65534:65534
ENTRYPOINT ["python", "-I", "-B", "/worker.py"]
