#!/usr/bin/env bash
# Delete this workflow run's artifacts named <name>, left by an earlier attempt of the
# run, so the job can upload it again. Nothing there (the first attempt) is fine.
# Usage: delete-run-artifact.sh <name>   (needs GH_TOKEN with actions: write,
# GITHUB_REPOSITORY and GITHUB_RUN_ID, which Actions sets)
set -euo pipefail
name="$1"
ids=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/artifacts?per_page=100" \
  --jq ".artifacts[] | select(.name == \"$name\") | .id")
for id in $ids; do
  echo "deleting artifact $name ($id) from an earlier attempt"
  gh api -X DELETE "repos/$GITHUB_REPOSITORY/actions/artifacts/$id"
done
