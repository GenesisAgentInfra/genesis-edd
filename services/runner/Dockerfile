FROM node:22-bookworm-slim AS tools
ENV INSTABOX_NO_TELEMETRY=1
RUN npm install -g instabox@0.8.582 --no-audit --no-fund
FROM python:3.12-slim-bookworm
COPY --from=tools /usr/local/lib/node_modules/instabox/cli/instabox-linux-amd64 /usr/local/bin/instabox
RUN instabox version && useradd -m runner
WORKDIR /srv
COPY server.py twins.py issue.py ./
COPY vm/ vm/
ENV INSTABOX_NO_TELEMETRY=1 INSTABOX_QUIET=1 PYTHONDONTWRITEBYTECODE=1
USER runner
CMD ["python", "-u", "server.py"]

