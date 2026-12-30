output "db" {
  value = aws_security_group.db.id
}

output "redis" {
  value = aws_security_group.redis.id
}
