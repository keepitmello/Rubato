#!/bin/bash
# 데스크톱 패키징과 같은 조립기를 쓴다. 내용이 그대로면 다시 쓰지 않는다.
set -euo pipefail
D="$(cd "$(dirname "$0")" && pwd)"
if [[ -f "$D/../scripts/find-node.sh" ]]; then
  . "$D/../scripts/find-node.sh"
  NODE="$(rubato_find_node)"
else
  NODE=node
fi
cd "$D"
exec "$NODE" --input-type=module -e 'import { buildPromptsInto } from "./manifest.mjs"; await buildPromptsInto(".", ".build");'
