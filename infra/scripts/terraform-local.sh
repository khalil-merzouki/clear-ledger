#!/usr/bin/env bash
source "$(dirname "$0")/common.sh"
require_floci
need terraform
case "${1:-}" in
  plan|apply|output|show|state|validate) tf "$@" ;;
  *) echo 'Usage: terraform-local.sh {plan|apply|output|show|state|validate} [arguments]. Use setup-state.sh for init and destroy.sh for cleanup.' >&2; exit 1 ;;
esac
