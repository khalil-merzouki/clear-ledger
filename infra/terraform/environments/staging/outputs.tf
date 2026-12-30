output "cluster_name" {
  value = module.stack.cluster_name
}

output "repositories" {
  value = module.stack.repositories
}

output "db_host" {
  value = module.stack.db_host
}

output "db_port" {
  value = module.stack.db_port
}

output "redis_host" {
  value = module.stack.redis_host
}

output "redis_port" {
  value = module.stack.redis_port
}

output "proof_bucket" {
  value = module.stack.proof_bucket
}

output "secret_name" {
  value = module.stack.secret_name
}

output "app_role" {
  value = module.stack.app_role
}

output "secrets_role" {
  value = module.stack.secrets_role
}

output "db_master_secret_arn" {
  value = module.stack.db_master_secret_arn
}
output "autoscaling_group_names" {
  value = module.stack.autoscaling_group_names
}

output "alb_role" {
  value = module.stack.alb_role
}
output "autoscaler_role" {
  value = module.stack.autoscaler_role
}

output "vpc_id" {
  value = module.stack.vpc_id
}
