module "networking" {
  source    = "../networking"
  name      = var.name
  cidr      = var.cidr
  azs       = ["${var.region}a", "${var.region}b"]
  nat_count = var.nat_count
}
module "iam" {
  source = "../iam"
  name   = var.name
}
module "eks" {
  source              = "../eks"
  name                = var.name
  subnets             = module.networking.application_subnets
  cluster_role        = module.iam.cluster_role
  node_role           = module.iam.node_role
  instance_type       = var.instance_type
  desired             = var.desired
  maximum             = var.maximum
  kubernetes_version  = var.kubernetes_version
  production          = var.production
  public_access_cidrs = var.public_access_cidrs
  depends_on          = [module.iam]
}
module "security_groups" {
  source                    = "../security-groups"
  name                      = var.name
  vpc_id                    = module.networking.vpc_id
  cluster_security_group_id = module.eks.security_group_id
}
module "ecr" {
  source = "../ecr"
  name   = var.name
  local  = var.local
}
module "rds" {
  source         = "../rds"
  name           = var.name
  subnets        = module.networking.data_subnets
  security_group = module.security_groups.db
  instance_class = var.db_class
  local          = var.local
  production     = var.production
  backup_days    = var.backup_days
}
module "elasticache" {
  source             = "../elasticache"
  name               = var.name
  subnets            = module.networking.data_subnets
  security_group     = module.security_groups.redis
  node_type          = var.cache_type
  local              = var.local
  production         = var.production
  auth_token         = var.redis_auth_token
  auth_token_version = var.redis_auth_token_version
}
module "s3" {
  source = "../s3"
  name   = "${var.name}-proofs-${var.account_id}"
  local  = var.local
}
module "secrets" {
  source = "../secrets"
  name   = var.name
  local  = var.local
}
module "workload_identity" {
  count                     = var.local ? 0 : 1
  source                    = "../workload-identity"
  name                      = var.name
  issuer                    = module.eks.oidc_issuer
  bucket_arn                = module.s3.arn
  secret_arn                = module.secrets.arn
  production                = var.production
  region                    = var.region
  account_id                = var.account_id
  autoscaling_group_names   = module.eks.autoscaling_group_names
  load_balancer_policy_json = var.load_balancer_policy_json
}
