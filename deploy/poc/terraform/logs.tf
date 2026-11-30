# Container logs: Docker's awslogs driver writes to one group per service (set in docker-compose.aws.yml), except
# mongo: its slow-operation lines can carry query values (email addresses, note text), so its log stays on the server
# (Docker's local driver; the runbook says how to read it). Terraform
# creates the groups, and the server's role can't (iam.tf allows CreateLogStream and PutLogEvents only). The groups are
# kept 30 days, the audit log's period, and encrypted with the project key (the key policy allows CloudWatch Logs
# for /roadmap-poc/* groups, kms.tf).
locals {
  log_services = ["api", "worker", "pdf", "caddy", "clamav", "otel-collector"]

  # Built from names, not read from the resources, so the role's policy and the groups can't drift apart silently
  # and the policy has the same text in every plan.
  log_group_arns = {
    for n in local.log_services : n => "arn:aws:logs:${var.region}:${local.account_id}:log-group:/roadmap-poc/${n}"
  }
}

resource "aws_cloudwatch_log_group" "service" {
  for_each = toset(local.log_services)

  name              = "/roadmap-poc/${each.key}"
  retention_in_days = 30
  kms_key_id        = aws_kms_key.main.arn
}
