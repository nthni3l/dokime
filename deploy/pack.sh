#!/usr/bin/env bash
# Pack the project for deploy (from Git Bash): bash deploy/pack.sh  ->  deploy/docket.tar.gz
set -euo pipefail
cd "$(dirname "$0")/.."
tar --owner=0 --group=0 --exclude=.venv --exclude=data-dev --exclude=__pycache__ --exclude=deploy/docket.tar.gz -czf deploy/docket.tar.gz app deploy requirements.txt README.md
echo "deploy/docket.tar.gz ($(du -h deploy/docket.tar.gz | cut -f1))"
