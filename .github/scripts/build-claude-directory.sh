#!/usr/bin/env bash
# Build a clean distribution from the checked-out commit, including tracked
# dotfiles in the example projects. The destination must be a new directory.
set -euo pipefail

destination=${1:?usage: build-claude-directory.sh NEW_DIRECTORY}
mkdir "$destination"
# The client runs the standalone control grader during eval audit.
git archive HEAD -- .claude-plugin assets bin examples guide hooks schemas skills src \
  services/runner/journey_audit.py \
  package.json package-lock.json README.md README.zh-CN.md CHANGELOG.md \
  LICENSE SECURITY.md THIRD_PARTY_NOTICES.md | tar -x -C "$destination"
test -s "$destination/services/runner/journey_audit.py"

# The Claude directory reserves top-level bin/ for executables it cannot
# install. Keep the CLI at the same depth so its own imports still resolve.
mv "$destination/bin" "$destination/cli"
find "$destination" -type f \( -name '*.js' -o -name '*.mjs' -o -name '*.json' -o -name '*.md' \) \
  -exec perl -pi -e 's{\bbin/(genesis-edd(?:-evaluate|-twin)?\.js)\b}{cli/$1}g' {} +
