---
name: Harbor npm lockfile URLs
description: External Docker builds must normalize Replit package proxy URLs before npm ci
---

## Rule
The Dockerfile must rewrite both `package-firewall.replit.local` and `package-firewall.replit.internal` resolved URLs in `package-lock.json` before running `npm ci` in every image stage.

**Why:** Replit can emit either internal hostname in the lockfile. Harbor runners cannot resolve those hosts, even when `npm ci --registry=https://registry.npmjs.org` is supplied, because npm follows the lockfile's `resolved` URLs.

**How to apply:** Keep the normalization in both builder and production stages, use a delimiter that does not conflict with the regex alternation, and verify an external `docker build` before pushing the pipeline change.

## Runner install order under disk limits
**Rule:** In the production image stage, run `npm ci` and clean its cache before installing larger Alpine runtime packages such as ffmpeg.

**Why:** The Harbor runner exhausted disk space during `npm ci` after the runtime packages had already consumed about 139 MiB; npm installation also needs temporary cache and extraction space.

**How to apply:** Keep JavaScript dependencies first, clean the npm cache, then install PostgreSQL/ffmpeg packages in the same production-stage command.

## esbuild platform binary in production
**Rule:** Do not omit optional dependencies from the production install while `drizzle-kit`/`tsx` and their esbuild packages remain in the runtime image.

**Why:** `esbuild` supplies its Linux executable through `@esbuild/linux-x64` optional dependencies; with `--omit=optional`, its postinstall tries a separate download, which failed with `ENOSPC` on the Harbor runner.

**How to apply:** Install required platform binaries through npm's lockfile or reuse a pruned production `node_modules` tree from the builder; if `ENOSPC` persists, the runner still needs more free Docker storage.