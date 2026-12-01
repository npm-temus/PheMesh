data "aws_caller_identity" "current" {}

locals {
  effective_task_subnets = length(var.task_subnet_ids) > 0 ? var.task_subnet_ids : var.public_subnet_ids
  bucket_name            = var.data_bucket_name != "" ? var.data_bucket_name : "${var.name_prefix}-releases-${data.aws_caller_identity.current.account_id}"
  web_image              = "${aws_ecr_repository.phemesh.repository_url}:${var.image_tag}"
}

# ── Container Registry (ECR) ─────────────────────────────────────────────────
resource "aws_ecr_repository" "phemesh" {
  name                 = var.name_prefix
  image_tag_mutability = "MUTABLE"
  force_delete         = var.allow_force_destroy

  image_scanning_configuration {
    scan_on_push = true
  }
}

resource "aws_ecr_lifecycle_policy" "phemesh" {
  repository = aws_ecr_repository.phemesh.name
  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Keep last 10 images"
      selection = {
        tagStatus   = "any"
        countType   = "imageCountMoreThan"
        countNumber = 10
      }
      action = { type = "expire" }
    }]
  })
}

# ── Canonical Release Backup Bucket (S3) ─────────────────────────────────────
resource "aws_s3_bucket" "releases" {
  bucket        = local.bucket_name
  force_destroy = var.allow_force_destroy
}

resource "aws_s3_bucket_public_access_block" "releases" {
  bucket                  = aws_s3_bucket.releases.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_versioning" "releases" {
  bucket = aws_s3_bucket.releases.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "releases" {
  bucket = aws_s3_bucket.releases.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

# ── Security Groups ──────────────────────────────────────────────────────────
resource "aws_security_group" "alb" {
  name        = "${var.name_prefix}-alb-sg"
  description = "Allow HTTP/HTTPS ingress to PheMesh ALB"
  vpc_id      = var.vpc_id

  ingress {
    from_port   = 80
    to_port     = 80
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  dynamic "ingress" {
    for_each = var.acm_certificate_arn != "" ? [1] : []
    content {
      from_port   = 443
      to_port     = 443
      protocol    = "tcp"
      cidr_blocks = ["0.0.0.0/0"]
    }
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group" "ecs_tasks" {
  name        = "${var.name_prefix}-ecs-tasks-sg"
  description = "Allow ALB to PheMesh port 3000 and outbound access (public biobanks, EFS, S3, ECR)"
  vpc_id      = var.vpc_id

  ingress {
    from_port       = 3000
    to_port         = 3000
    protocol        = "tcp"
    security_groups = [aws_security_group.alb.id]
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group" "efs" {
  name        = "${var.name_prefix}-efs-sg"
  description = "Allow NFS (2049) only from PheMesh ECS tasks"
  vpc_id      = var.vpc_id

  ingress {
    from_port       = 2049
    to_port         = 2049
    protocol        = "tcp"
    security_groups = [aws_security_group.ecs_tasks.id]
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

# ── Shared Read-Only Release & Warm Cache Storage (EFS, Elastic Throughput) ──
resource "aws_efs_file_system" "data" {
  creation_token   = "${var.name_prefix}-data"
  encrypted        = true
  performance_mode = "generalPurpose"
  throughput_mode  = "elastic"
}

resource "aws_efs_mount_target" "data" {
  for_each        = toset(local.effective_task_subnets)
  file_system_id  = aws_efs_file_system.data.id
  subnet_id       = each.value
  security_groups = [aws_security_group.efs.id]
}

# POSIX 1000:1000 matches `USER node` in PheMesh's Dockerfile.
resource "aws_efs_access_point" "release" {
  file_system_id = aws_efs_file_system.data.id

  posix_user {
    uid = 1000
    gid = 1000
  }

  root_directory {
    path = "/releases/${var.release_id}"
    creation_info {
      owner_uid   = 1000
      owner_gid   = 1000
      permissions = "0755"
    }
  }

  lifecycle {
    create_before_destroy = true
  }
}

# Used only by the one-off sync/seal task so new releases (e.g. v2) can be synced
# and sealed on EFS before switching the live web service's `release_id`.
resource "aws_efs_access_point" "releases_root" {
  file_system_id = aws_efs_file_system.data.id

  posix_user {
    uid = 1000
    gid = 1000
  }

  root_directory {
    path = "/releases"
    creation_info {
      owner_uid   = 1000
      owner_gid   = 1000
      permissions = "0755"
    }
  }
}

resource "aws_efs_access_point" "cache" {
  file_system_id = aws_efs_file_system.data.id

  posix_user {
    uid = 1000
    gid = 1000
  }

  root_directory {
    path = "/cache"
    creation_info {
      owner_uid   = 1000
      owner_gid   = 1000
      permissions = "0755"
    }
  }
}

# ── Application Load Balancer (ALB) ──────────────────────────────────────────
resource "aws_lb" "phemesh" {
  name               = "${var.name_prefix}-alb"
  internal           = false
  load_balancer_type = "application"
  security_groups    = [aws_security_group.alb.id]
  subnets            = var.public_subnet_ids
  # Extended idle timeout for streaming NDJSON cross-biobank search/compare responses.
  idle_timeout       = 120
}

resource "aws_lb_target_group" "phemesh" {
  name        = "${var.name_prefix}-tg"
  port        = 3000
  protocol    = "HTTP"
  target_type = "ip"
  vpc_id      = var.vpc_id

  health_check {
    path                = "/api/health"
    interval            = 30
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 3
    matcher             = "200"
  }
}

resource "aws_lb_listener" "http_direct" {
  count             = var.acm_certificate_arn == "" && !var.enable_cloudfront_https ? 1 : 0
  load_balancer_arn = aws_lb.phemesh.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.phemesh.arn
  }
}

resource "random_password" "cloudfront_origin_verify" {
  count   = var.acm_certificate_arn == "" && var.enable_cloudfront_https ? 1 : 0
  length  = 32
  special = false
}

resource "aws_lb_listener" "http_cloudfront_origin" {
  count             = var.acm_certificate_arn == "" && var.enable_cloudfront_https ? 1 : 0
  load_balancer_arn = aws_lb.phemesh.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type = "fixed-response"
    fixed_response {
      content_type = "text/plain"
      message_body = "Direct HTTP access is disabled. Use the HTTPS CloudFront URL."
      status_code  = "403"
    }
  }
}

resource "aws_lb_listener_rule" "cloudfront_origin_verify" {
  count        = var.acm_certificate_arn == "" && var.enable_cloudfront_https ? 1 : 0
  listener_arn = aws_lb_listener.http_cloudfront_origin[0].arn
  priority     = 10

  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.phemesh.arn
  }

  condition {
    http_header {
      http_header_name = "X-Origin-Verify"
      values           = [random_password.cloudfront_origin_verify[0].result]
    }
  }
}

# ── Optional CloudFront HTTPS Frontend (no custom domain / ACM required) ─────
resource "aws_cloudfront_distribution" "phemesh" {
  count           = var.acm_certificate_arn == "" && var.enable_cloudfront_https ? 1 : 0
  enabled         = true
  is_ipv6_enabled = true
  http_version    = "http2and3"
  price_class     = "PriceClass_200"
  comment         = "${var.name_prefix} HTTPS frontend"

  origin {
    domain_name = aws_lb.phemesh.dns_name
    origin_id   = "${var.name_prefix}-alb"

    custom_header {
      name  = "X-Origin-Verify"
      value = random_password.cloudfront_origin_verify[0].result
    }

    custom_origin_config {
      http_port                = 80
      https_port               = 443
      origin_protocol_policy   = "http-only"
      origin_ssl_protocols     = ["TLSv1.2"]
      origin_read_timeout      = 60
      origin_keepalive_timeout = 60
    }
  }

  default_cache_behavior {
    target_origin_id         = "${var.name_prefix}-alb"
    viewer_protocol_policy   = "redirect-to-https"
    allowed_methods          = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods           = ["GET", "HEAD"]
    compress                 = true
    cache_policy_id          = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" # CachingDisabled
    origin_request_policy_id = "216adef6-5c7f-47e4-b989-5492eafa07d3" # AllViewer
  }

  ordered_cache_behavior {
    path_pattern             = "/_next/static/*"
    target_origin_id         = "${var.name_prefix}-alb"
    viewer_protocol_policy   = "redirect-to-https"
    allowed_methods          = ["GET", "HEAD", "OPTIONS"]
    cached_methods           = ["GET", "HEAD"]
    compress                 = true
    cache_policy_id          = "658327ea-f89d-4fab-a63d-7e88639e58f6" # CachingOptimized
    origin_request_policy_id = "b689b0a8-53d0-40ab-baf2-68738e2966ac" # AllViewerExceptHostHeader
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

resource "aws_lb_listener" "http_redirect" {
  count             = var.acm_certificate_arn != "" ? 1 : 0
  load_balancer_arn = aws_lb.phemesh.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type = "redirect"
    redirect {
      port        = "443"
      protocol    = "HTTPS"
      status_code = "HTTP_301"
    }
  }
}

resource "aws_lb_listener" "https" {
  count             = var.acm_certificate_arn != "" ? 1 : 0
  load_balancer_arn = aws_lb.phemesh.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.acm_certificate_arn

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.phemesh.arn
  }
}

# ── IAM Roles (Least Privilege) ──────────────────────────────────────────────
data "aws_iam_policy_document" "ecs_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "ecs_execution" {
  name               = "${var.name_prefix}-ecs-execution"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

# Inline least-privilege execution policy (avoids iam:AttachRolePolicy, which
# PowerUser SSO roles commonly deny, while scoping ECR & Logs to PheMesh).
resource "aws_iam_role_policy" "ecs_execution" {
  name = "${var.name_prefix}-ecs-execution-policy"
  role = aws_iam_role.ecs_execution.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "ecr:GetAuthorizationToken",
          "ecr:BatchCheckLayerAvailability",
          "ecr:GetDownloadUrlForLayer",
          "ecr:BatchGetImage",
        ]
        Resource = "*"
      },
      {
        Effect = "Allow"
        Action = [
          "logs:CreateLogStream",
          "logs:PutLogEvents",
        ]
        Resource = [
          "${aws_cloudwatch_log_group.web.arn}:*",
          "${aws_cloudwatch_log_group.sync.arn}:*",
        ]
      }
    ]
  })
}

resource "aws_iam_role" "ecs_web_task" {
  name               = "${var.name_prefix}-ecs-web-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

resource "aws_iam_role_policy" "ecs_web_efs" {
  name = "${var.name_prefix}-web-efs-policy"
  role = aws_iam_role.ecs_web_task.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["elasticfilesystem:ClientMount"]
        Resource = aws_efs_file_system.data.arn
        Condition = {
          StringEquals = {
            "elasticfilesystem:AccessPointArn" = aws_efs_access_point.release.arn
          }
        }
      },
      {
        Effect   = "Allow"
        Action   = ["elasticfilesystem:ClientMount", "elasticfilesystem:ClientWrite"]
        Resource = aws_efs_file_system.data.arn
        Condition = {
          StringEquals = {
            "elasticfilesystem:AccessPointArn" = aws_efs_access_point.cache.arn
          }
        }
      }
    ]
  })
}

resource "aws_iam_role" "ecs_sync_task" {
  name               = "${var.name_prefix}-ecs-sync-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

resource "aws_iam_role_policy" "ecs_sync_policy" {
  name = "${var.name_prefix}-sync-s3-efs-policy"
  role = aws_iam_role.ecs_sync_task.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["s3:ListBucket"]
        Resource = aws_s3_bucket.releases.arn
      },
      {
        Effect   = "Allow"
        Action   = ["s3:GetObject"]
        Resource = "${aws_s3_bucket.releases.arn}/*"
      },
      {
        Effect   = "Allow"
        Action   = ["elasticfilesystem:ClientMount", "elasticfilesystem:ClientWrite"]
        Resource = aws_efs_file_system.data.arn
        Condition = {
          StringEquals = {
            "elasticfilesystem:AccessPointArn" = [
              aws_efs_access_point.releases_root.arn,
              aws_efs_access_point.cache.arn,
            ]
          }
        }
      }
    ]
  })
}

# ── CloudWatch Logs & ECS Cluster / Tasks / Service ──────────────────────────
resource "aws_cloudwatch_log_group" "web" {
  name              = "/ecs/${var.name_prefix}-web"
  retention_in_days = 14
}

resource "aws_cloudwatch_log_group" "sync" {
  name              = "/ecs/${var.name_prefix}-release-sync"
  retention_in_days = 14
}

resource "aws_ecs_cluster" "phemesh" {
  name = "${var.name_prefix}-cluster"

  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

resource "aws_ecs_task_definition" "web" {
  family                   = "${var.name_prefix}-web"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = tostring(var.web_cpu)
  memory                   = tostring(var.web_memory)
  execution_role_arn       = aws_iam_role.ecs_execution.arn
  task_role_arn            = aws_iam_role.ecs_web_task.arn

  runtime_platform {
    cpu_architecture        = var.cpu_architecture
    operating_system_family = "LINUX"
  }

  volume {
    name = "phemesh-release"
    efs_volume_configuration {
      file_system_id     = aws_efs_file_system.data.id
      transit_encryption = "ENABLED"
      authorization_config {
        access_point_id = aws_efs_access_point.release.id
        iam             = "ENABLED"
      }
    }
  }

  volume {
    name = "phemesh-cache"
    efs_volume_configuration {
      file_system_id     = aws_efs_file_system.data.id
      transit_encryption = "ENABLED"
      authorization_config {
        access_point_id = aws_efs_access_point.cache.id
        iam             = "ENABLED"
      }
    }
  }

  container_definitions = jsonencode([
    {
      name      = "phemesh"
      image     = local.web_image
      essential = true
      portMappings = [{
        containerPort = 3000
        protocol      = "tcp"
      }]
      environment = [
        { name = "NODE_ENV", value = "production" },
        { name = "HOSTNAME", value = "0.0.0.0" },
        { name = "PORT", value = "3000" },
        { name = "PHEWEB_DATA_DIR", value = "/data" },
        { name = "PHEWEB_SCAN_CACHE_DIR", value = "/cache/pheweb-scans" },
        { name = "PHEWEB_SCAN_CACHE_MAX_ENTRIES", value = tostring(var.scan_cache_max_entries) },
        { name = "PHEWEB_SCAN_CACHE_TTL_DAYS", value = tostring(var.scan_cache_ttl_days) },
        { name = "PHEWEB_SCAN_CACHE_WAIT_LOCK_MS", value = "15000" },
        { name = "EXPORTS_ENABLED", value = "true" },
        { name = "REGION_ANNOTATIONS_ENABLED", value = "true" },
        { name = "VARIANT_LOOKUPS_ENABLED", value = "true" }
      ]
      mountPoints = [
        { sourceVolume = "phemesh-release", containerPath = "/data", readOnly = true },
        { sourceVolume = "phemesh-cache", containerPath = "/cache", readOnly = false }
      ]
      healthCheck = {
        command = [
          "CMD-SHELL",
          "node -e \"fetch('http://127.0.0.1:3000/api/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))\""
        ]
        interval    = 30
        timeout     = 5
        retries     = 3
        startPeriod = 60
      }
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          "awslogs-group"         = aws_cloudwatch_log_group.web.name
          "awslogs-region"        = var.aws_region
          "awslogs-stream-prefix" = "web"
        }
      }
    }
  ])
}

resource "aws_ecs_task_definition" "sync" {
  family                   = "${var.name_prefix}-release-sync"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = "2048"
  memory                   = "4096"
  execution_role_arn       = aws_iam_role.ecs_execution.arn
  task_role_arn            = aws_iam_role.ecs_sync_task.arn

  runtime_platform {
    cpu_architecture        = var.cpu_architecture
    operating_system_family = "LINUX"
  }

  volume {
    name = "phemesh-releases-root"
    efs_volume_configuration {
      file_system_id     = aws_efs_file_system.data.id
      transit_encryption = "ENABLED"
      authorization_config {
        access_point_id = aws_efs_access_point.releases_root.id
        iam             = "ENABLED"
      }
    }
  }

  volume {
    name = "phemesh-cache"
    efs_volume_configuration {
      file_system_id     = aws_efs_file_system.data.id
      transit_encryption = "ENABLED"
      authorization_config {
        access_point_id = aws_efs_access_point.cache.id
        iam             = "ENABLED"
      }
    }
  }

  container_definitions = jsonencode([
    {
      name       = "sync-from-s3"
      image      = "public.ecr.aws/aws-cli/aws-cli:latest"
      essential  = false
      entryPoint = ["sh", "-c"]
      environment = [
        { name = "RELEASE_ID", value = var.release_id }
      ]
      command = [
        "set -eu; TARGET=\"/releases/$${RELEASE_ID}\"; mkdir -p \"$TARGET\"; echo \"[sync] Syncing s3://${aws_s3_bucket.releases.bucket}/releases/$${RELEASE_ID}/data -> $TARGET\"; aws s3 sync \"s3://${aws_s3_bucket.releases.bucket}/releases/$${RELEASE_ID}/data\" \"$TARGET\" --delete --exclude \"release-manifest.json\" --exclude \".DS_Store\" --exclude \"*/.DS_Store\"; if aws s3 ls \"s3://${aws_s3_bucket.releases.bucket}/releases/$${RELEASE_ID}/pheweb-scans/\" >/dev/null 2>&1; then mkdir -p /cache/pheweb-scans; echo \"[sync] Syncing warm plot cache -> /cache/pheweb-scans\"; aws s3 sync \"s3://${aws_s3_bucket.releases.bucket}/releases/$${RELEASE_ID}/pheweb-scans\" /cache/pheweb-scans; fi; echo \"[sync] S3 -> EFS sync complete.\""
      ]
      mountPoints = [
        { sourceVolume = "phemesh-releases-root", containerPath = "/releases", readOnly = false },
        { sourceVolume = "phemesh-cache", containerPath = "/cache", readOnly = false }
      ]
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          "awslogs-group"         = aws_cloudwatch_log_group.sync.name
          "awslogs-region"        = var.aws_region
          "awslogs-stream-prefix" = "sync"
        }
      }
    },
    {
      name      = "seal-manifest"
      image     = local.web_image
      essential = true
      dependsOn = [{
        containerName = "sync-from-s3"
        condition     = "SUCCESS"
      }]
      entryPoint = ["sh", "-c"]
      environment = [
        { name = "RELEASE_ID", value = var.release_id }
      ]
      command = ["node scripts/create-release-manifest.mjs \"/releases/$${RELEASE_ID}\""]
      mountPoints = [
        { sourceVolume = "phemesh-releases-root", containerPath = "/releases", readOnly = false }
      ]
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          "awslogs-group"         = aws_cloudwatch_log_group.sync.name
          "awslogs-region"        = var.aws_region
          "awslogs-stream-prefix" = "seal"
        }
      }
    }
  ])
}

resource "aws_ecs_service" "web" {
  name                              = "${var.name_prefix}-web"
  cluster                           = aws_ecs_cluster.phemesh.id
  task_definition                   = aws_ecs_task_definition.web.arn
  desired_count                     = var.desired_count
  launch_type                       = "FARGATE"
  health_check_grace_period_seconds = 60

  network_configuration {
    subnets          = local.effective_task_subnets
    security_groups  = [aws_security_group.ecs_tasks.id]
    assign_public_ip = var.assign_public_ip
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.phemesh.arn
    container_name   = "phemesh"
    container_port   = 3000
  }

  depends_on = [
    aws_efs_mount_target.data,
    aws_lb_listener.http_direct,
    aws_lb_listener_rule.cloudfront_origin_verify,
    aws_lb_listener.https,
    aws_iam_role_policy.ecs_execution,
  ]
}
