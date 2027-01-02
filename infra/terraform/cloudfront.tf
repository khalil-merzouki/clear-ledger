resource "aws_cloudfront_vpc_origin" "app" {
  vpc_origin_endpoint_config {
    name                   = local.name
    arn                    = aws_lb.app.arn
    http_port              = 80
    https_port             = 443
    origin_protocol_policy = "http-only"
    origin_ssl_protocols {
      items    = ["TLSv1.2"]
      quantity = 1
    }
  }
  depends_on = [aws_lb_listener.http, aws_vpc_security_group_ingress_rule.cloudfront]
}
# Separate generated HTTPS hostnames preserve the existing root-based apps.
resource "aws_cloudfront_distribution" "app" {
  for_each            = local.endpoints
  enabled             = true
  comment             = "${local.name}-${each.key}"
  price_class         = "PriceClass_100"
  wait_for_deployment = true
  is_ipv6_enabled     = true
  origin {
    domain_name = aws_lb.app.dns_name
    origin_id   = local.name
    vpc_origin_config {
      vpc_origin_id       = aws_cloudfront_vpc_origin.app.id
      origin_read_timeout = 60
    }
    custom_header {
      name  = "X-ClearLedger-Route"
      value = each.key
    }
  }
  default_cache_behavior {
    target_origin_id         = local.name
    viewer_protocol_policy   = "redirect-to-https"
    allowed_methods          = ["GET", "HEAD", "OPTIONS", "PUT", "PATCH", "POST", "DELETE"]
    cached_methods           = ["GET", "HEAD"]
    cache_policy_id          = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" # CachingDisabled
    origin_request_policy_id = "216adef6-5c7f-47e4-b989-5492eafa07d3" # AllViewer
  }
  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }
  viewer_certificate {
    cloudfront_default_certificate = true
  }
}
