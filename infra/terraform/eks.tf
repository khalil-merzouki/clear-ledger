module "eks" {
  source  = "terraform-aws-modules/eks/aws"
  version = "21.24.2"

  name                                     = local.name
  kubernetes_version                       = var.kubernetes_version
  upgrade_policy                           = { support_type = "STANDARD" }
  endpoint_private_access                  = true
  endpoint_public_access                   = true
  endpoint_public_access_cidrs             = [var.admin_cidr]
  enable_cluster_creator_admin_permissions = true
  enable_irsa                              = false

  vpc_id     = module.vpc.vpc_id
  subnet_ids = module.vpc.private_subnets

  # EKS 1.28+ has default envelope encryption using an AWS-owned key.
  create_kms_key                         = false
  encryption_config                      = null
  create_cloudwatch_log_group            = true
  cloudwatch_log_group_retention_in_days = 7

  addons = {
    vpc-cni                = { before_compute = true }
    eks-pod-identity-agent = { before_compute = true }
    kube-proxy             = {}
    coredns                = {}
  }

  eks_managed_node_groups = {
    sandbox = {
      ami_type          = "AL2023_x86_64_STANDARD"
      instance_types    = [var.instance_type]
      subnet_ids        = [module.vpc.private_subnets[0]]
      min_size          = 1
      max_size          = 1
      desired_size      = 1
      enable_monitoring = false
      block_device_mappings = {
        root = {
          device_name = "/dev/xvda"
          ebs = {
            volume_type           = "gp3"
            volume_size           = 40
            encrypted             = true
            delete_on_termination = true
          }
        }
      }
    }
  }
  tags = local.tags
}

resource "aws_eks_addon" "ebs" {
  cluster_name = module.eks.cluster_name
  addon_name   = "aws-ebs-csi-driver"
  pod_identity_association {
    role_arn        = aws_iam_role.pod["ebs"].arn
    service_account = "ebs-csi-controller-sa"
  }
  depends_on = [aws_iam_role_policy_attachment.ebs]
}
