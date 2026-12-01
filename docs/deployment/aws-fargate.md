# AWS ECS Fargate + EFS deployment

Deploy PheMesh as a serverless, read-only container service on **Amazon ECS Fargate (ARM64 / Graviton)** backed by **Amazon EFS (Elastic Throughput)** for the mounted local release (`/data`) and persistent plot cache (`/cache/pheweb-scans`), with **Amazon S3** as your canonical versioned release backup.

All Terraform modules, standalone ECS task definitions, and the S3 upload helper live under `deploy/aws-fargate/`.

## Architecture

```text
Internet
  -> Application Load Balancer (HTTPS via ACM, idle timeout 120s, health check /api/health)
  -> ECS Fargate Service (ARM64, 1 vCPU / 4 GB RAM, Docker image from ECR)
       ├─ /data                 <- EFS Access Point #1 (readOnly: true, POSIX 1000:1000)
       └─ /cache                <- EFS Access Point #2 (readOnly: false, POSIX 1000:1000)
                                   PHEWEB_SCAN_CACHE_DIR=/cache/pheweb-scans

Amazon S3 (canonical archive)
  -> One-off Fargate task (`phemesh-release-sync`)
       1. `sync-from-s3`: mirrors release + warm plot cache onto EFS
       2. `seal-manifest`: runs `node scripts/create-release-manifest.mjs /data` directly on EFS
```

### Why the manifest is sealed on EFS

PheMesh verifies each file in `release-manifest.json` against `size`, `mtimeMs`, **and `ctimeMs`**. Uploading files to EFS changes `ctimeMs`, so `phemesh-release-sync` seals `release-manifest.json` directly on EFS after syncing from S3. This guarantees the running service reports `releaseKind: "manifest"` (immutable SHA-256 provenance) rather than falling back to `live_fingerprint`.

## Step-by-step deployment (Terraform)

### 1. Provision AWS infrastructure

```bash
cd deploy/aws-fargate/terraform
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars with your vpc_id and public_subnet_ids (2+ AZs),
# leaving desired_count = 0 until the first image push and data sync finish.

terraform init
terraform apply
```

Note the outputs (`ecr_repository_url`, `s3_releases_bucket`, `alb_dns_name`, and `run_sync_task_command`).

### 2. Build and push the ARM64 container image

On Apple Silicon Macs, `linux/arm64` builds natively with zero emulation and runs ~20% cheaper on AWS Fargate Graviton:

```bash
ECR_URL=$(terraform -chdir=deploy/aws-fargate/terraform output -raw ecr_repository_url)
AWS_REGION=ap-southeast-1

aws ecr get-login-password --region "$AWS_REGION" \
  | docker login --username AWS --password-stdin "${ECR_URL%/*}"

docker buildx build --platform linux/arm64 -t "${ECR_URL}:latest" --push .
```

### 3. Upload your local release to S3

From the repository root (excludes `.ingest-work/` and your laptop's `release-manifest.json`):

```bash
S3_BUCKET=$(terraform -chdir=deploy/aws-fargate/terraform output -raw s3_releases_bucket)
./deploy/aws-fargate/sync-to-s3.sh "$S3_BUCKET" helios-sg10k-v1
```

### 4. Sync S3 -> EFS and seal `release-manifest.json`

Run the command printed by Terraform (`run_sync_task_command`), which launches the one-off `phemesh-release-sync` Fargate task:

```bash
eval "$(terraform -chdir=deploy/aws-fargate/terraform output -raw run_sync_task_command)"
```

Watch CloudWatch log group `/ecs/phemesh-release-sync` until `seal-manifest` logs `Created release-manifest.json for ... files` and exits `0`.

### 5. Start the web service and verify

Set `desired_count = 1` (and optionally `acm_certificate_arn` for HTTPS) in `terraform.tfvars` and apply:

```bash
terraform -chdir=deploy/aws-fargate/terraform apply
```

Verify health and all 6 release layers against the live ALB or custom domain:

```bash
ALB_DNS=$(terraform -chdir=deploy/aws-fargate/terraform output -raw alb_dns_name)
curl --fail-with-body "http://${ALB_DNS}/api/health"
```

Expected response: `{"ok":true,"ready":true}`.

## Zero-downtime release updates

Because `phemesh-release-sync` mounts the parent `/releases` EFS access point, you stage and seal the new release **before** touching the live web service:

1. Upload the new release under a new `release_id` (for example `helios-sg10k-v2`):
   ```bash
   ./deploy/aws-fargate/sync-to-s3.sh "$S3_BUCKET" helios-sg10k-v2
   ```
2. Run `phemesh-release-sync` with a container `RELEASE_ID` override so `/releases/helios-sg10k-v2` is synced and sealed on EFS while `v1` continues serving live traffic:
   ```bash
   eval "$(terraform -chdir=deploy/aws-fargate/terraform output -raw run_sync_task_command) \
     --overrides '{\"containerOverrides\":[{\"name\":\"sync-from-s3\",\"environment\":[{\"name\":\"RELEASE_ID\",\"value\":\"helios-sg10k-v2\"}]},{\"name\":\"seal-manifest\",\"environment\":[{\"name\":\"RELEASE_ID\",\"value\":\"helios-sg10k-v2\"}]}]}'"
   ```
3. Once `seal-manifest` exits `0`, set `release_id = "helios-sg10k-v2"` in `terraform.tfvars` and run `terraform apply`. ECS performs a zero-downtime rolling cutover to the pre-sealed `v2` directory (roll back anytime by reverting `release_id` to `helios-sg10k-v1`).

## Using AWS Console / CLI without Terraform

If you prefer managing AWS resources manually, use the standalone templates directly:

- `deploy/aws-fargate/task-definition.web.json`
- `deploy/aws-fargate/task-definition.sync.json`

Replace `<ACCOUNT_ID>`, `<REGION>`, `<IMAGE_TAG>`, `<EFS_FILE_SYSTEM_ID>`, `<EFS_RELEASE_ACCESS_POINT_ID>`, `<EFS_RELEASES_ROOT_ACCESS_POINT_ID>`, `<EFS_CACHE_ACCESS_POINT_ID>`, and `<S3_DATA_BUCKET>` before registering with `aws ecs register-task-definition`. Ensure all EFS Access Points use POSIX `uid=1000`, `gid=1000` to match `USER node` in `Dockerfile`, and set EFS to **Elastic Throughput**.
