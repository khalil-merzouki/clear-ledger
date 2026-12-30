output "bucket" {
  value = aws_s3_bucket.proofs.id
}

output "arn" {
  value = aws_s3_bucket.proofs.arn
}
