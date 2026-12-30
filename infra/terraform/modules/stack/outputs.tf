output "cluster_name" {
  value = module.eks.name
}

output "repositories" {
  value = module.ecr.repositories
}

output "db_host" {
  value = module.rds.host
}

output "db_port" {
  value = module.rds.port
}

output "redis_host" {
  value = module.elasticache.host
}

output "redis_port" {
  value = module.elasticache.port
}

output "proof_bucket" {
  value = module.s3.bucket
}

output "secret_name" {
  value = module.secrets.name
}

output "app_role" {
  value = try(module.workload_identity[0].app_role, null)
}

output "secrets_role" {
  value = try(module.workload_identity[0].secrets_role, null)
}

output "db_master_secret_arn" {
  value = module.rds.master_secret_arn
}
output "autoscaling_group_names" {
  value = module.eks.autoscaling_group_names
}

output "alb_role" {
  value = try(module.workload_identity[0].alb_role, null)
}
output "autoscaler_role" {
  value = try(module.workload_identity[0].autoscaler_role, null)
}

output "vpc_id" {
  value = module.networking.vpc_id
}
