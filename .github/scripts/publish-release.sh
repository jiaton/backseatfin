#!/usr/bin/env bash
# Publish the GitHub release for a tag with these files, safe to run again: the first
# run creates the release (notes generated), a re-run replaces the files of the release
# that is already there (and leaves its notes alone).
# Usage: publish-release.sh <tag> <file>...
set -euo pipefail
tag="$1"
shift
if gh release view "$tag" >/dev/null 2>&1; then
  echo "release $tag exists: replacing its files"
  gh release upload "$tag" "$@" --clobber
else
  gh release create "$tag" "$@" --generate-notes --verify-tag
fi
