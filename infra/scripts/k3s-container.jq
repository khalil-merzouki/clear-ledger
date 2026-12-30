# Match the published port returned by EKS, not Floci's internal container name.
.[]
| select(.State.Running == true)
| select((.NetworkSettings.Networks // {}) | has($network))
| select(any((.NetworkSettings.Ports["6443/tcp"] // [])[]; .HostPort == $port))
| .Id
