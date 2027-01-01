locals {
  pod_roles = {
    secrets = { namespace = "external-secrets", account = "external-secrets" }
    alb     = { namespace = "kube-system", account = "aws-load-balancer-controller" }
    ebs     = { namespace = "kube-system", account = "ebs-csi-controller-sa" }
  }
}
resource "aws_iam_role" "pod" {
  for_each = local.pod_roles
  name     = "${local.name}-${each.key}"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "pods.eks.amazonaws.com" }
      Action    = ["sts:AssumeRole", "sts:TagSession"]
      Condition = { StringEquals = {
        "aws:RequestTag/kubernetes-namespace"       = each.value.namespace
        "aws:RequestTag/kubernetes-service-account" = each.value.account
        "aws:RequestTag/eks-cluster-name"           = local.name
      } }
    }]
  })
}
resource "aws_eks_pod_identity_association" "controller" {
  for_each        = { for k, v in local.pod_roles : k => v if k != "ebs" }
  cluster_name    = module.eks.cluster_name
  namespace       = each.value.namespace
  service_account = each.value.account
  role_arn        = aws_iam_role.pod[each.key].arn
}
resource "aws_iam_role_policy_attachment" "ebs" {
  role       = aws_iam_role.pod["ebs"].name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonEBSCSIDriverPolicy"
}
resource "aws_iam_role_policy" "secrets" {
  role = aws_iam_role.pod["secrets"].name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
      Resource = [for secret in aws_secretsmanager_secret.app : secret.arn]
    }]
  })
}
# The controller only registers targets; Terraform owns ALB, listeners and security groups.
resource "aws_iam_role_policy" "alb" {
  role = aws_iam_role.pod["alb"].name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["ec2:Describe*", "elasticloadbalancing:Describe*", "iam:ListServerCertificates", "acm:ListCertificates", "acm:DescribeCertificate", "tag:GetResources"], Resource = "*" },
      { Effect = "Allow", Action = ["elasticloadbalancing:RegisterTargets", "elasticloadbalancing:DeregisterTargets"], Resource = [for group in aws_lb_target_group.app : group.arn] }
    ]
  })
}
