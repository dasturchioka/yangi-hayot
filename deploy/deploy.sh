#!/usr/bin/env bash
# Builds and restarts Yangi Hayot from the code already checked out in this repo
# (the CD wrapper `deploy/ssh-deploy.sh` fetches the branch first). Run on the server.
#   1. database dump into backups/ (kept 14 days), so a bad migration can be undone;
#   2. build the images, restart server, bot and web (migrations run on server start);
#   3. wait for /health, show the server log if it does not come up.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p backups media

stamp=$(date +%F-%H%M%S)
docker compose exec -T postgres pg_dump -U yh -Fc yangi_hayot > "backups/deploy-$stamp.dump"
find backups -name 'deploy-*.dump' -mtime +14 -delete
echo "backup: backups/deploy-$stamp.dump"

docker compose --profile bot build
docker compose --profile bot up -d

for _ in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:4380/health >/dev/null; then
    echo "deployed: $(git log --oneline -1)"
    exit 0
  fi
  sleep 2
done
echo 'health check failed' >&2
docker compose logs --tail 80 server >&2
exit 1
