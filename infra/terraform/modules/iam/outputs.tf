output "cluster_role" {
  value = aws_iam_role.cluster.arn
}

output "node_role" {
  value = aws_iam_role.node.arn
}
