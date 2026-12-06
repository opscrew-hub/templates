#!/bin/sh
# Idempotent first-deploy setup for Home Assistant.
# Seeds reverse-proxy-ready `configuration.yaml` and completes the unauthenticated user onboarding
# step once against localhost so no public account-creation page stays open.
set -eu
exec python3 /usr/local/bin/opscrew-bootstrap.py
