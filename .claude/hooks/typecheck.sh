#!/bin/bash
# Claude Code Stop hook: type-check the project when an agent finishes a turn. Errors go back to
# the agent, which keeps working to fix them. If it already got one round of errors and they are
# still there, it may stop; the errors are then shown to the person (and the git hooks still refuse
# the commit).
cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/../..}" || exit 0
[ -x node_modules/.bin/tsc ] || exit 0 # not installed yet: nothing to check with
active=$(jq -r '.stop_hook_active // false' 2>/dev/null)
out=$(node_modules/.bin/tsc --pretty false 2>&1) && exit 0
errors=$(printf '%s\n' "$out" | head -40)
if [ "$active" = "true" ]; then
  jq -n --arg m "Type errors remain (npx tsc):
$errors" '{systemMessage: $m}'
else
  jq -n --arg r "The TypeScript check (npx tsc) fails. Fix these errors before finishing:
$errors" '{decision: "block", reason: $r}'
fi
exit 0
