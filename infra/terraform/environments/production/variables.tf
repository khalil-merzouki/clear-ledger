variable "region" {
  type    = string
  default = "eu-west-3"
}

variable "account_id" {
  type = string
  validation {
    condition     = can(regex("^[0-9]{12}$", var.account_id)) && var.account_id != "000000000000"
    error_message = "Supply the real 12-digit AWS account ID for this environment."
  }
}

variable "public_access_cidrs" {
  type = list(string)
  validation {
    condition     = length(var.public_access_cidrs) > 0 && alltrue([for cidr in var.public_access_cidrs : can(cidrhost(cidr, 0)) && cidr != "0.0.0.0/0" && cidr != "::/0"])
    error_message = "Specify restricted administrator CIDRs for the EKS API."
  }
}

variable "kubernetes_version" {
  type    = string
  default = "1.35"
}

variable "redis_auth_token" {
  type      = string
  sensitive = true
  ephemeral = true
}

variable "redis_auth_token_version" {
  type    = number
  default = 1
}

variable "load_balancer_policy_path" {
  type        = string
  description = "Path to the official AWS Load Balancer Controller IAM policy JSON matching the installed controller version."
}
