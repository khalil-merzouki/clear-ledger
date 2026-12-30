output "vpc_id" {
  value = aws_vpc.this.id
}

output "public_subnets" {
  value = aws_subnet.public[*].id
}

output "application_subnets" {
  value = aws_subnet.application[*].id
}

output "data_subnets" {
  value = aws_subnet.data[*].id
}
