#!/usr/bin/env bash
# Build and (re)start the production stack on the VPS.
#   ./scripts/deploy.sh            # git pull + build + restart
#   ./scripts/deploy.sh --no-pull  # build + restart the current checkout
set -euo pipefail
cd "$(dirname "$0")/.."

COMPOSE=(docker compose -f docker-compose.prod.yml)

if [[ ! -f .env ]]; then
  echo "Brak pliku .env - skopiuj .env.example do .env i uzupełnij sekrety." >&2
  exit 1
fi

if [[ "${1:-}" != "--no-pull" ]]; then
  git pull --ff-only
fi

mkdir -p backups

# One image at a time: Maven and the Angular build in parallel can exhaust 4 GB RAM.
for service in auth-service weather-service simulation-service edge; do
  echo "==> Building ${service}"
  "${COMPOSE[@]}" build "${service}"
done

echo "==> Starting stack"
"${COMPOSE[@]}" up -d --remove-orphans

# Drop dangling images left behind by the rebuild (keeps the 50 GB disk tidy).
docker image prune -f >/dev/null

"${COMPOSE[@]}" ps
