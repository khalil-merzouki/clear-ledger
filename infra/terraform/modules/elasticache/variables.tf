variable "name" {
  type = string
}

variable "subnets" {
  type = list(string)
}

variable "security_group" {
  type = string
}

variable "node_type" {
  type = string
}

variable "local" {
  type = bool
}

variable "production" {
  type = bool
}

variable "auth_token" {
  type      = string
  default   = null
  sensitive = true
  ephemeral = true
}

variable "auth_token_version" {
  type    = number
  default = 1
}
