FROM denoland/deno:2.6.3

WORKDIR /app

RUN mkdir -p /data /app/uploads /deno-dir && chown -R deno:deno /app /data /deno-dir
USER deno

# Cache dependencies before copying application source so code edits reuse this layer.
COPY --chown=deno:deno deno.json deno.lock* ./
RUN deno install

COPY --chown=deno:deno drizzle ./drizzle
COPY --chown=deno:deno src ./src
RUN deno cache src/main.ts

ENV DATABASE_URL=file:/data/tasks.db
ENV PORT=8000
ENV UPLOAD_DIR=/app/uploads

EXPOSE 8000

CMD ["run", "--unstable-kv", "--unstable-cron", "--allow-net", "--allow-env", "--allow-read", "--allow-write", "--allow-ffi", "--allow-sys", "src/main.ts"]
