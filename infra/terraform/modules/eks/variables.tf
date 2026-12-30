variable "name" {
  type = string
}

variable "subnets" {
  type = list(string)
}

variable "cluster_role" {
  type = string
}

variable "node_role" {
  type = string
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

variable "public_access_cidrs" {
  type = list(string)
}

variable "production" {
  type = bool
}
