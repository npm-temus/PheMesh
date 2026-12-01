variable "aws_region" {
  description = "AWS region to deploy PheMesh into."
  type        = string
  default     = "ap-southeast-1"
}

variable "name_prefix" {
  description = "Resource name prefix."
  type        = string
  default     = "phemesh"
}

variable "vpc_id" {
  description = "Existing VPC ID for the ALB, EFS mount targets, and ECS Fargate tasks."
  type        = string
}

variable "public_subnet_ids" {
  description = "At least two public subnet IDs in different Availability Zones for the ALB (and Fargate tasks when assign_public_ip=true)."
  type        = list(string)
}

variable "task_subnet_ids" {
  description = "Subnet IDs for ECS Fargate tasks and EFS mount targets (one subnet per AZ). Leave empty to reuse public_subnet_ids (avoids NAT Gateway cost)."
  type        = list(string)
  default     = []
}

variable "assign_public_ip" {
  description = "Assign public IPs to Fargate tasks. Keep true when running in public subnets without a NAT Gateway; set false when running in private subnets with NAT/VPC endpoints."
  type        = bool
  default     = true
}

variable "release_id" {
  description = "Active immutable release folder under EFS /releases/<release_id> and S3 releases/<release_id>/."
  type        = string
  default     = "helios-sg10k-v1"
}

variable "image_tag" {
  description = "Container image tag in the created ECR repository."
  type        = string
  default     = "latest"
}

variable "cpu_architecture" {
  description = "Fargate CPU architecture (ARM64 recommended for Graviton cost savings and native Apple Silicon builds)."
  type        = string
  default     = "ARM64"

  validation {
    condition     = contains(["ARM64", "X86_64"], var.cpu_architecture)
    error_message = "cpu_architecture must be ARM64 or X86_64."
  }
}

variable "web_cpu" {
  description = "Fargate CPU units for the web task (1024 = 1 vCPU)."
  type        = number
  default     = 1024
}

variable "web_memory" {
  description = "Fargate memory (MiB) for the web task."
  type        = number
  default     = 4096
}

variable "desired_count" {
  description = "Number of running PheMesh web tasks. Start at 0 before the first image push & S3->EFS sync, then set to 1+."
  type        = number
  default     = 0
}

variable "scan_cache_max_entries" {
  description = "PHEWEB_SCAN_CACHE_MAX_ENTRIES (at least 2x trait count + buffer; 400 covers 153 SG10K traits)."
  type        = number
  default     = 400
}

variable "scan_cache_ttl_days" {
  description = "PHEWEB_SCAN_CACHE_TTL_DAYS inactivity TTL for EFS scan snapshots (365 keeps immutable releases warm year-round; 0 disables expiry)."
  type        = number
  default     = 365
}

variable "acm_certificate_arn" {
  description = "Optional ACM certificate ARN for HTTPS (443) on the ALB. Leave empty to serve HTTP (80) during initial bring-up."
  type        = string
  default     = ""
}

variable "data_bucket_name" {
  description = "Optional globally unique S3 bucket name for canonical release backups. Defaults to <name_prefix>-releases-<account_id>."
  type        = string
  default     = ""
}

variable "enable_cloudfront_https" {
  description = "Place an Amazon CloudFront HTTPS distribution in front of the ALB (gives a trusted https://<id>.cloudfront.net URL without needing Route53/ACM). Ignored when acm_certificate_arn is set."
  type        = bool
  default     = false
}

variable "allow_force_destroy" {
  description = "Allow terraform destroy to delete non-empty S3 bucket and ECR repository (useful for temporary/testing environments; keep false in production)."
  type        = bool
  default     = false
}
