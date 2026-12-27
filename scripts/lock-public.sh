#!/bin/sh
# Rewrites any private npm mirror in package-lock.json to the public registry (same tarballs, same integrity hashes).
sed -i '' -E 's#https://[^/"]+/artifactory/api/npm/[^/"]+/#https://registry.npmjs.org/#g' package-lock.json
