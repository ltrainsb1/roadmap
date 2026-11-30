output "registry" {
  description = "The ECR registry host."
  value       = "${local.account_id}.dkr.ecr.${var.region}.amazonaws.com"
}

output "releases_bucket" {
  value = aws_s3_bucket.releases.id
}

output "files_bucket" {
  value = aws_s3_bucket.files.id
}

output "backup_bucket" {
  value = aws_s3_bucket.backups.id
}

output "kms_key_arn" {
  value = aws_kms_key.main.arn
}

output "instance_id" {
  description = "The server, for SSM Session Manager."
  value       = aws_instance.server.id
}

output "public_ip" {
  description = "The server's Elastic IP."
  value       = aws_eip.server.public_ip
}

output "deploy_role_arn" {
  description = "The role the deploy workflow assumes (GitHub variable POC_DEPLOY_ROLE_ARN)."
  value       = aws_iam_role.deploy.arn
}

output "alerts_topic_arn" {
  description = "The SNS topic that alarm emails go through."
  value       = aws_sns_topic.alerts.arn
}
