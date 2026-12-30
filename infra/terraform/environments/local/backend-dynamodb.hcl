# Explicit compatibility fallback only; do not mix locking modes between clients.
bucket = "clearledger-local-tfstate"
key = "infrastructure/terraform.tfstate"
region = "eu-west-3"
endpoints = { s3 = "http://localhost:4566", sts = "http://localhost:4566", dynamodb = "http://localhost:4566" }
skip_credentials_validation = true
skip_region_validation = true
skip_requesting_account_id = true
skip_metadata_api_check = true
use_path_style = true
use_lockfile = false
dynamodb_table = "clearledger-local-tflock"
