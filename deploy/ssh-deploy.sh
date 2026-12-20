#!/usr/bin/env bash
# CD entry point on the server: the forced command of the deploy SSH key
# (root's authorized_keys), installed as /usr/local/bin/yangihayot-deploy.
# The branch comes as the SSH command (`ssh root@host spec/1-yangi-mini-app`).
# Kept outside the repo on purpose: it rewrites the checkout, then runs the
# freshly checked-out deploy/deploy.sh.
set -euo pipefail
branch="${SSH_ORIGINAL_COMMAND:-spec/1-yangi-mini-app}"
[[ "$branch" =~ ^[A-Za-z0-9._/-]+$ ]] || { echo "bad branch: $branch" >&2; exit 2; }

exec 9>/var/lock/yangihayot-deploy.lock
flock 9 # one deploy at a time

cd /opt/yangi-hayot
git fetch -q origin "$branch"
git checkout -q -f -B "$branch" "origin/$branch"
git clean -fdq # env files, backups and media are gitignored and stay
echo "deploying $branch: $(git log --oneline -1)"
exec bash deploy/deploy.sh
