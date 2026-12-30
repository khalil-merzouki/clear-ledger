resource "aws_eks_cluster" "this" {
  name     = var.name
  role_arn = var.cluster_role
  version  = var.kubernetes_version
  vpc_config {
    subnet_ids              = var.subnets
    endpoint_private_access = true
    endpoint_public_access  = true
    public_access_cidrs     = var.public_access_cidrs
  }
}
resource "aws_eks_node_group" "this" {
  cluster_name    = aws_eks_cluster.this.name
  node_group_name = "${var.name}-workers"
  node_role_arn   = var.node_role
  subnet_ids      = var.subnets
  instance_types  = [var.instance_type]
  lifecycle {
    ignore_changes = [scaling_config[0].desired_size]
  }
  scaling_config {
    desired_size = var.desired
    min_size     = var.desired
    max_size     = var.maximum
  }
}

resource "aws_eks_addon" "metrics_server" {
  count        = var.production ? 1 : 0
  cluster_name = aws_eks_cluster.this.name
  addon_name   = "metrics-server"
  depends_on   = [aws_eks_node_group.this]
}
