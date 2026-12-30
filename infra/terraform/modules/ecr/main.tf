resource "aws_ecr_repository" "this" {
  for_each             = toset(["server", "view", "demo", "migrations"])
  name                 = "${var.name}-${each.key}"
  image_tag_mutability = "IMMUTABLE"
  force_delete         = var.local
  image_scanning_configuration {
    scan_on_push = !var.local
  }
}
