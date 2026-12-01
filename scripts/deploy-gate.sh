#!/usr/bin/env bash
# SSH forced command for the GitHub Actions deploy key (installed by
# vps-setup.sh as /usr/local/bin/sailboats-deploy). Whatever the client asks
# for, the key can do exactly one thing: deploy a commit that is on origin/main,
# using the images CI pushed to ghcr.io for that commit.
#
#   printf '%s' "$GHCR_TOKEN" | ssh deploy@vps "<40-char sha> <ghcr user>"
#
# The token on stdin is optional (only needed while the ghcr.io packages are
# private); it is used for one pull and logged out right after.
set -euo pipefail

APP_DIR=/opt/sailboats

read -r sha ghcr_user extra <<<"${SSH_ORIGINAL_COMMAND:-}" || true
if [[ ! "${sha:-}" =~ ^[0-9a-f]{40}$ || -n "${extra:-}" ]]; then
  echo "Expected '<40-char commit sha> [<ghcr user>]', got: '${SSH_ORIGINAL_COMMAND:-}'" >&2
  exit 2
fi
if [[ -n "${ghcr_user:-}" && ! "$ghcr_user" =~ ^[A-Za-z0-9-]{1,39}$ ]]; then
  echo "Invalid ghcr user: '${ghcr_user}'" >&2
  exit 2
fi

cd "$APP_DIR"
git fetch --quiet origin main
if ! git merge-base --is-ancestor "$sha" origin/main; then
  echo "Commit ${sha} is not on origin/main - refusing to deploy." >&2
  exit 3
fi
git checkout --quiet --detach "$sha"
echo "==> Checked out $(git log --oneline -1)"

token=""
if [[ ! -t 0 ]]; then
  token="$(cat)"
fi
if [[ -n "$token" ]]; then
  trap 'docker logout ghcr.io >/dev/null 2>&1 || true' EXIT
  printf '%s' "$token" | docker login ghcr.io -u "${ghcr_user:-github-actions}" --password-stdin >/dev/null
fi

./scripts/deploy.sh --image-tag "$sha"
