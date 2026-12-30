resource "aws_db_subnet_group" "this" {
  name       = var.name
  subnet_ids = var.subnets
}
resource "aws_db_instance" "this" {
  identifier                  = var.name
  engine                      = "postgres"
  engine_version              = "17"
  instance_class              = var.instance_class
  allocated_storage           = 20
  db_name                     = "clearledger"
  username                    = "clearledger"
  password                    = var.local ? "clearledger_local" : null
  manage_master_user_password = var.local ? null : true
  db_subnet_group_name        = aws_db_subnet_group.this.name
  vpc_security_group_ids      = [var.security_group]
  publicly_accessible         = false
  storage_encrypted           = true
  multi_az                    = var.production
  backup_retention_period     = var.backup_days
  deletion_protection         = var.production
  skip_final_snapshot         = !var.production
  final_snapshot_identifier   = var.production ? "${var.name}-final" : null
}
