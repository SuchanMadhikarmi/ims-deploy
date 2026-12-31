#!/usr/bin/env bash
# ./deploy/add-user.sh                 add a DevOps admin or change a password (add QA people in the browser)
# ./deploy/add-user.sh --remove NAME   remove a user
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
[[ -x .node/bin/node ]] && PATH="$PWD/.node/bin:$PATH"
exec node server/add-user.ts "$@"
