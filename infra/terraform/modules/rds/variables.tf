variable "name" {
  type = string
}

variable "subnets" {
  type = list(string)
}

variable "security_group" {
  type = string
}

variable "instance_class" {
  type = string
}

variable "local" {
  type = bool
}

variable "production" {
  type = bool
}

variable "backup_days" {
  type = number
}
