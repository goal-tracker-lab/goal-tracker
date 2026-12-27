#!/bin/sh
# Rewrites the internal npm mirror host in package-lock.json to the public registry (same tarballs, same integrity hashes).
sed -i '' 's|https://artprod.dev.bloomberg.com/artifactory/api/npm/npm-repos/|https://registry.npmjs.org/|g' package-lock.json
