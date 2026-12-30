variable "name" {
  type = string
}

variable "issuer" {
  type = string
}

variable "bucket_arn" {
  type = string
}

variable "secret_arn" {
  type = string
}

variable "production" {
  type = bool
}
variable "region" {
  type = string
}
variable "account_id" {
  type = string
}
variable "autoscaling_group_names" {
  type = list(string)
}
variable "load_balancer_policy_json" {
  type = string
}
