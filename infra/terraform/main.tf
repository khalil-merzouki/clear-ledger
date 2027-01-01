# Single disposable environment. Shared state and budget are bootstrapped separately.
locals {
  name = "clearledger-sandbox"
  tags = {
    Project     = "clearledger"
    Environment = "sandbox"
    ManagedBy   = "terraform"
  }
  images = toset(["server", "view", "demo", "migrations"])
  endpoints = {
    view = 80
    demo = 4180
  }
}
data "aws_availability_zones" "available" {
  state = "available"
}
