variable "name" {
  type = string
}

variable "account_id" {
  type = string
}

variable "region" {
  type = string
}

variable "cidr" {
  type = string
}

variable "local" {
  type = bool
}

variable "production" {
  type = bool
}

variable "nat_count" {
  type = number
}

variable "instance_type" {
  type = string
}

variable "desired" {
  type = number
}

variable "maximum" {
  type = number
}

variable "kubernetes_version" {
  type = string
}

variable "db_class" {
  type = string
}

variable "cache_type" {
  type = string
}

variable "backup_days" {
  type = number
}

variable "public_access_cidrs" {
  type = list(string)
}

variable "redis_auth_token" {
  type      = string
  default   = null
  sensitive = true
  ephemeral = true
}

variable "redis_auth_token_version" {
  type    = number
  default = 1
}

variable "load_balancer_policy_json" {
  type    = string
  default = null
}
