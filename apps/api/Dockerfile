FROM python:3.13-slim

WORKDIR /app

# Avoid apt-get (Coolify hosts often hit transient Debian mirror failures).
# Install Python deps from the committed wheelhouse so Coolify builds do not
# need outbound access to pypi.org during docker build (common DinD failure).

ENV SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt \
    REQUESTS_CA_BUNDLE=/etc/ssl/certs/ca-certificates.crt \
    SSL_CERT_DIR=/etc/ssl/certs \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_ROOT_USER_ACTION=ignore

COPY requirements-prod.txt requirements-ocr.txt requirements-face.txt ./
COPY wheels ./wheels

# Scanned-document OCR (RapidOCR + onnxruntime, ~90 MB) is opt-in because it is
# not in the offline wheelhouse: --build-arg INSTALL_OCR=1 pulls it from PyPI.
ARG INSTALL_OCR=0

RUN python -m pip install --no-cache-dir --no-index --find-links=/app/wheels \
      -r requirements-prod.txt \
    && rm -rf /app/wheels \
    && if [ "$INSTALL_OCR" = "1" ]; then \
         python -m pip install --no-cache-dir -r requirements-ocr.txt \
         && python -m pip uninstall -y opencv-python \
         && python -m pip install --no-cache-dir opencv-python-headless; \
       fi

COPY alembic.ini .
COPY alembic ./alembic
COPY src ./src
COPY scripts ./scripts
COPY mcp-server ./mcp-server
COPY docker/entrypoint.sh /entrypoint.sh
RUN sed -i 's/\r$//' /entrypoint.sh && chmod +x /entrypoint.sh \
    && mkdir -p \
      /app/var/crm-attachments \
      /app/var/asset-storage \
      /app/var/ess-documents \
      /app/var/project-trackers \
      /app/var/marketing-deliverables \
      /app/var/marketing-image-posts \
      /app/var/face-models

ENV PYTHONPATH=/app/src
ENV API_HOST=0.0.0.0
ENV API_PORT=8000
ENV OBJECT_STORAGE_BACKEND=s3
ENV ASSET_STORAGE_BACKEND=s3

# start-period must cover Alembic on boot; Coolify rolling updates keep the
# previous container until this check passes (or remove the new one on failure).
# API containers probe /health; worker/beat (same image) skip HTTP — they do not
# listen on 8000, so a shared API probe marks them unhealthy forever.
# Role is written by entrypoint to /tmp/container_role (HEALTHCHECK is a separate process).
# start-period covers Alembic + first-boot AuraFace (~250MB) download into /app/var
HEALTHCHECK --interval=10s --timeout=5s --start-period=600s --retries=30 \
    CMD python -c "import os,urllib.request,pathlib; role=pathlib.Path('/tmp/container_role').read_text().strip() if pathlib.Path('/tmp/container_role').exists() else 'api'; raise SystemExit(0) if role!='api' else urllib.request.urlopen('http://127.0.0.1:%s/api/v1/health'%os.environ.get('API_PORT','8000'),timeout=4)"

EXPOSE 8000

ENTRYPOINT ["/entrypoint.sh"]
CMD ["api"]
