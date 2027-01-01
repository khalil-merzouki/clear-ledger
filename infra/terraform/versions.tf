terraform {
  required_version = ">= 1.11"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.75.0"
    }
  }
  backend "s3" {
    use_lockfile = true
    encrypt      = true
  }
}
