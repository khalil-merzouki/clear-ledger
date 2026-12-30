#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR=$(cd "$(dirname "$0")/.." && pwd)
filter="$SCRIPT_DIR/k3s-container.jq"
fixture='[
  {"Id":"correct","Name":"/floci-eks-eu-west-3-000000000000-clearledger-local-node","State":{"Running":true},"NetworkSettings":{"Networks":{"clearledger-floci-network":{}},"Ports":{"6443/tcp":[{"HostPort":"6501"}]}}},
  {"Id":"other-cluster","State":{"Running":true},"NetworkSettings":{"Networks":{"clearledger-floci-network":{}},"Ports":{"6443/tcp":[{"HostPort":"6502"}]}}},
  {"Id":"wrong-network","State":{"Running":true},"NetworkSettings":{"Networks":{"other":{}},"Ports":{"6443/tcp":[{"HostPort":"6501"}]}}},
  {"Id":"stopped","State":{"Running":false},"NetworkSettings":{"Networks":{"clearledger-floci-network":{}},"Ports":{"6443/tcp":[{"HostPort":"6501"}]}}},
  {"Id":"wrong-internal-port","State":{"Running":true},"NetworkSettings":{"Networks":{"clearledger-floci-network":{}},"Ports":{"8080/tcp":[{"HostPort":"6501"}]}}},
  {"Id":"no-ports","State":{"Running":true},"NetworkSettings":{"Networks":{"clearledger-floci-network":{}},"Ports":null}}
]'
select_port() { jq -r --arg port "$1" --arg network clearledger-floci-network -f "$filter"; }
[[ $(select_port 6501 <<< "$fixture") == correct ]]
[[ $(select_port 6502 <<< "$fixture") == other-cluster ]]
[[ -z $(select_port 6599 <<< "$fixture") ]]
ambiguous=$(jq '.[0] as $first | . + [$first | .Id = "duplicate"]' <<< "$fixture" | select_port 6501)
[[ "$ambiguous" == $'correct\nduplicate' ]]
echo 'k3s container discovery: all four checks passed'
