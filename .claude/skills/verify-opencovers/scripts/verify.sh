#!/usr/bin/env bash
# up | doctor | down | run. See verify.mjs.
exec node "$(cd "$(dirname "$0")" && pwd -P)/verify.mjs" "$@"
