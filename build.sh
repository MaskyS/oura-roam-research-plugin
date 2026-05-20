#!/usr/bin/env bash
set -euo pipefail

npm run build

cp plugin/extension.js extension.js
cp plugin/extension.css extension.css
