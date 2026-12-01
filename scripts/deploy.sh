#!/usr/bin/env bash
# (Re)start the production stack on the VPS.
#   ./scripts/deploy.sh --image-tag <sha>  # pull the images CI pushed to ghcr.io (used by GitHub Actions)
#   ./scripts/deploy.sh                    # fallback: check out origin/main, build on the VPS
#   ./scripts/deploy.sh --no-pull          # fallback: build the current checkout
set -euo pipefail
cd "$(dirname "$0")/.."

COMPOSE=(docker compose -f docker-compose.prod.yml)

if [[ ! -f .env ]]; then
  echo "Brak pliku .env - skopiuj .env.example do .env i uzupełnij sekrety." >&2
  exit 1
fi

mode="${1:-build-latest}"
case "$mode" in
  --image-tag)
    # Images are built and tested by CI; the VPS only downloads them.
    export IMAGE_TAG="${2:?usage: deploy.sh --image-tag <tag>}"
    echo "==> Pulling images ${IMAGE_TAG}"
    "${COMPOSE[@]}" pull --quiet
    up_args=(--no-build)
    # Old releases are not dangling (they keep their sha tag): drop every image
    # no container uses. Any release can be pulled again from ghcr.io.
    prune_args=(-a)
    ;;
  build-latest | --no-pull)
    if [[ "$mode" == build-latest ]]; then
      git fetch --quiet origin main
      git checkout --quiet --detach origin/main
    fi
    # One image at a time: Maven and the Angular build in parallel can exhaust 4 GB RAM.
    for service in auth-service weather-service simulation-service edge; do
      echo "==> Building ${service}"
      "${COMPOSE[@]}" build "${service}"
    done
    up_args=()
    # Keep base images (Maven, Node) for the next build; drop only dangling ones.
    prune_args=()
    ;;
  *)
    echo "Nieznana opcja: ${mode}" >&2
    exit 2
    ;;
esac

mkdir -p backups

echo "==> Starting stack"
"${COMPOSE[@]}" up -d --remove-orphans --wait --wait-timeout 180 "${up_args[@]}"

docker image prune -f "${prune_args[@]}" >/dev/null

"${COMPOSE[@]}" ps
