output "cluster_name" { value = module.eks.cluster_name }
output "region" { value = var.region }
output "vpc_id" { value = module.vpc.vpc_id }
output "repositories" { value = { for k, v in aws_ecr_repository.image : k => v.repository_url } }
output "secret_names" { value = { for k, v in aws_secretsmanager_secret.app : k => v.name } }
output "target_group_arns" { value = { for k, v in aws_lb_target_group.app : k => v.arn } }
output "endpoints" { value = { for k, v in aws_cloudfront_distribution.app : k => "https://${v.domain_name}" } }
