FROM python:3.12-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 TWINS_ASSETS=/app/assets
COPY requirements.lock .
RUN pip install --no-cache-dir --require-hashes -r requirements.lock
COPY twins twins
COPY assets assets
USER 65532:65532
CMD ["sh", "-c", "exec python -m uvicorn twins.app:app --host 0.0.0.0 --port ${PORT:-8080} --no-access-log"]
