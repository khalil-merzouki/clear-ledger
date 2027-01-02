resource "aws_secretsmanager_secret" "app" {
  for_each = toset(["app", "demo", "dependencies"])
  name     = "${local.name}/${each.key}"
  # Only sandbox secrets: no recovery window and no values in Terraform.
  recovery_window_in_days = 0
}
