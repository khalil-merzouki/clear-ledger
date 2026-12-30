output "name" {
  value = aws_secretsmanager_secret.app.name
}

output "arn" {
  value = aws_secretsmanager_secret.app.arn
}
