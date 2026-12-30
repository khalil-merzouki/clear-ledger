output "app_role" {
  value = aws_iam_role.this["app"].arn
}

output "secrets_role" {
  value = aws_iam_role.this["secrets"].arn
}

output "alb_role" {
  value = aws_iam_role.this["alb"].arn
}
output "autoscaler_role" {
  value = try(aws_iam_role.this["autoscaler"].arn, null)
}
