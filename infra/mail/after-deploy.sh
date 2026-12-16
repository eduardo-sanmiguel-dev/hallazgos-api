#!/usr/bin/env bash
# Installed at ~/comportarte-messaging/after-deploy.sh; invoked by the deploy.
set -Eeuo pipefail
API_DIR="${API_RELEASE_DIR:-$HOME/hallazgos-api}"
cd "$API_DIR"
if [ ! -f dist/mail-worker.js ]; then exit 0; fi
export NODE_ENV=production
if [ "$(docker inspect comportarte-mail-redis --format '{{.State.Health.Status}}')" != 'healthy' ]; then
  echo 'Mail Redis is not healthy; worker activation aborted' >&2
  exit 1
fi
started_at=$(date +%s)
expected_cwd="${API_PM2_CWD:-$API_DIR}"
same_cwd=$(pm2 jlist | node -e '
  const expected = process.argv[1].replace(/\/+$/, "");
  let raw = "";
  process.stdin.on("data", (d) => (raw += d)).on("end", () => {
    try {
      const entries = JSON.parse(raw).filter((p) => p.name === "mail-worker");
      const ok =
        entries.length === 1 &&
        entries[0].pm2_env?.pm_cwd?.replace(/\/+$/, "") === expected;
      console.log(ok ? "1" : "0");
    } catch {
      console.log("0");
    }
  });
' "$expected_cwd")
if [ "$same_cwd" = "1" ]; then
  pm2 startOrReload ecosystem.config.js --only mail-worker --update-env
else
  if pm2 describe mail-worker >/dev/null 2>&1; then pm2 delete mail-worker; fi
  pm2 start ecosystem.config.js --only mail-worker --update-env
fi
ready=false
for attempt in $(seq 1 20); do
  if node dist/mail-admin.js health "$started_at" >/dev/null 2>&1; then ready=true; break; fi
  sleep 2
done
if [ "$ready" != true ]; then
  echo 'Mail worker did not report a fresh heartbeat; inspect pm2 logs mail-worker' >&2
  exit 1
fi
pm2 save
python3 "$HOME/comportarte-messaging/provision-observe.py" --activate
node dist/mail-admin.js report
echo 'Mail worker verified, saved for reboot and monitoring activated'
