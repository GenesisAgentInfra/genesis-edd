FROM node:22-bookworm-slim AS tools
ENV INSTABOX_NO_TELEMETRY=1
RUN npm install -g instabox@0.8.582 --no-audit --no-fund
RUN npm install --prefix /tools --no-audit --no-fund --ignore-scripts @stripe/cli-linux-x64@1.56.2
FROM python:3.12-slim-bookworm
COPY --from=tools /usr/local/lib/node_modules/instabox/cli/instabox-linux-amd64 /usr/local/bin/instabox
COPY --from=tools /tools/node_modules/@stripe/cli-linux-x64/bin/stripe /usr/local/bin/stripe
RUN stripe version && instabox version && useradd -m runner
WORKDIR /srv
COPY server.py twins.py issue.py native_stripe.py native_supabase.py native_unstructured.py native_documenso.py session.py reserve.py ./
COPY native/ native/
COPY browser_*.py observed_*.py journey_audit.py desktop_recorder.py browser-requirements.txt ./
COPY vm/ vm/
ENV INSTABOX_NO_TELEMETRY=1 INSTABOX_QUIET=1 PYTHONDONTWRITEBYTECODE=1
USER runner
CMD ["python", "-u", "server.py"]
