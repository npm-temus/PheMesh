output "alb_dns_name" {
  description = "Public DNS name of the PheMesh Application Load Balancer."
  value       = aws_lb.phemesh.dns_name
}

output "cloudfront_domain_name" {
  description = "CloudFront HTTPS domain name when enable_cloudfront_https=true."
  value       = length(aws_cloudfront_distribution.phemesh) > 0 ? aws_cloudfront_distribution.phemesh[0].domain_name : ""
}

output "phemesh_url" {
  description = "Primary public URL for PheMesh."
  value       = var.acm_certificate_arn != "" ? "https://${aws_lb.phemesh.dns_name}" : (length(aws_cloudfront_distribution.phemesh) > 0 ? "https://${aws_cloudfront_distribution.phemesh[0].domain_name}" : "http://${aws_lb.phemesh.dns_name}")
}

output "ecr_repository_url" {
  description = "ECR repository URL to push the ARM64 PheMesh container image."
  value       = aws_ecr_repository.phemesh.repository_url
}

output "s3_releases_bucket" {
  description = "S3 bucket name for canonical local release uploads."
  value       = aws_s3_bucket.releases.bucket
}

output "ecs_cluster_name" {
  description = "ECS cluster name."
  value       = aws_ecs_cluster.phemesh.name
}

output "ecs_web_service_name" {
  description = "ECS web service name."
  value       = aws_ecs_service.web.name
}

output "efs_file_system_id" {
  description = "EFS filesystem ID backing /data and /cache."
  value       = aws_efs_file_system.data.id
}

output "run_sync_task_command" {
  description = "Ready-to-run AWS CLI command to sync S3 -> EFS and seal release-manifest.json on EFS."
  value       = "aws ecs run-task --region ${var.aws_region} --cluster ${aws_ecs_cluster.phemesh.name} --launch-type FARGATE --task-definition ${aws_ecs_task_definition.sync.family} --network-configuration \"awsvpcConfiguration={subnets=[${join(",", local.effective_task_subnets)}],securityGroups=[${aws_security_group.ecs_tasks.id}],assignPublicIp=${var.assign_public_ip ? "ENABLED" : "DISABLED"}}\""
}
