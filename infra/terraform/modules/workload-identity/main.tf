resource "aws_iam_openid_connect_provider" "this" {
  url            = var.issuer
  client_id_list = ["sts.amazonaws.com"]
}
resource "aws_iam_role" "this" {
  for_each           = merge({ app = "clearledger:app", secrets = "external-secrets:external-secrets", alb = "kube-system:aws-load-balancer-controller" }, var.production ? { autoscaler = "kube-system:cluster-autoscaler" } : {})
  name               = "${var.name}-${each.key}"
  assume_role_policy = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Principal = { Federated = aws_iam_openid_connect_provider.this.arn }, Action = "sts:AssumeRoleWithWebIdentity", Condition = { StringEquals = { "${trimprefix(var.issuer, "https://")}:aud" = "sts.amazonaws.com", "${trimprefix(var.issuer, "https://")}:sub" = "system:serviceaccount:${each.value}" } } }] })
}
resource "aws_iam_role_policy" "app" {
  role   = aws_iam_role.this["app"].name
  policy = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Action = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], Resource = "${var.bucket_arn}/*" }] })
}
resource "aws_iam_role_policy" "secrets" {
  role   = aws_iam_role.this["secrets"].name
  policy = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Action = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"], Resource = var.secret_arn }] })
}

resource "aws_iam_policy" "alb" {
  name   = "${var.name}-alb-controller"
  policy = var.load_balancer_policy_json
}
resource "aws_iam_role_policy_attachment" "alb" {
  role       = aws_iam_role.this["alb"].name
  policy_arn = aws_iam_policy.alb.arn
}
resource "aws_iam_role_policy" "autoscaler" {
  count = var.production ? 1 : 0
  role  = aws_iam_role.this["autoscaler"].name
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = ["autoscaling:DescribeAutoScalingGroups", "autoscaling:DescribeAutoScalingInstances", "autoscaling:DescribeLaunchConfigurations", "autoscaling:DescribeScalingActivities", "autoscaling:DescribeTags", "ec2:DescribeImages", "ec2:DescribeInstanceTypes", "ec2:DescribeLaunchTemplateVersions", "ec2:GetInstanceTypesFromInstanceRequirements", "eks:DescribeNodegroup"], Resource = "*" },
    { Effect = "Allow", Action = ["autoscaling:SetDesiredCapacity", "autoscaling:TerminateInstanceInAutoScalingGroup"], Resource = [for name in var.autoscaling_group_names : "arn:aws:autoscaling:${var.region}:${var.account_id}:autoScalingGroup:*:autoScalingGroupName/${name}"] }
  ] })
}
