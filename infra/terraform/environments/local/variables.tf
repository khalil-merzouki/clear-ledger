variable "region" {
  type    = string
  default = "eu-west-3"
  validation {
    condition     = var.region == "eu-west-3"
    error_message = "The local backend and scripts are configured for eu-west-3."
  }
}

variable "account_id" {
  type    = string
  default = "000000000000"
  validation {
    condition     = var.account_id == "000000000000"
    error_message = "Use the local emulator account only."
  }
}

variable "public_access_cidrs" {
  type    = list(string)
  default = ["0.0.0.0/0"]
}

variable "kubernetes_version" {
  type    = string
  default = "1.35"
}

variable "redis_auth_token_version" {
  type    = number
  default = 1
}
