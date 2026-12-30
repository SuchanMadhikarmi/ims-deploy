#!/usr/bin/env bash
# ./deploy/add-user.sh                 add a user or change a password
# ./deploy/add-user.sh --remove NAME   remove a user
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
[[ -x .node/bin/node ]] && PATH="$PWD/.node/bin:$PATH"
exec node server/add-user.ts "$@"
