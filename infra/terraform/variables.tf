variable "region" {
  type    = string
  default = "eu-west-3"
}
variable "aws_account_id" {
  description = "Explicit sandbox AWS account guard."
  type        = string
  validation {
    condition     = can(regex("^[0-9]{12}$", var.aws_account_id))
    error_message = "Use the 12-digit sandbox AWS account ID."
  }
}
variable "admin_cidr" {
  description = "Your public IPv4 address with /32; never open the API to everyone."
  type        = string
  validation {
    condition     = can(cidrnetmask(var.admin_cidr)) && endswith(var.admin_cidr, "/32")
    error_message = "Provide a single IPv4 address with /32."
  }
}
variable "kubernetes_version" {
  type    = string
  default = "1.36"
}
variable "instance_type" {
  type    = string
  default = "t3.large"
}
