# Alarms, all emailed through SNS: server errors, a slow API, the site being down, a missed backup and full disks.
# Every alarm notifies on alarm and on recovery.
locals {
  # Route 53 publishes health-check metrics only in us-east-1, and an alarm can only notify a topic in its own region.
  # In us-east-1 the one alerts topic serves; elsewhere the site-down alarm gets its own topic.
  health_topic_separate  = var.region != "us-east-1"
  health_alarm_topic_arn = local.health_topic_separate ? aws_sns_topic.alerts_health[0].arn : aws_sns_topic.alerts.arn
  api_log_group_name     = aws_cloudwatch_log_group.service["api"].name
  metrics_namespace      = "Roadmap/POC"
  disk_alarm_paths       = { root = "/", data = "/srv/mongo" }
}

resource "aws_sns_topic" "alerts" {
  name              = "roadmap-poc-alerts"
  kms_master_key_id = aws_kms_key.main.arn
}

resource "aws_sns_topic_subscription" "alerts_email" {
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

# The us-east-1 topic for the site-down alarm, when the stack is somewhere else. It has its own key, because a key
# can only be used in its own region.
resource "aws_kms_key" "alerts_health" {
  count    = local.health_topic_separate ? 1 : 0
  provider = aws.us_east_1

  description         = "roadmap-poc-alerts-health"
  enable_key_rotation = true

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AccountRoot"
        Effect    = "Allow"
        Principal = { AWS = "arn:aws:iam::${local.account_id}:root" }
        Action    = "kms:*"
        Resource  = "*"
      },
      {
        Sid       = "SnsUsesTheKeyForThisAccount"
        Effect    = "Allow"
        Principal = { Service = "sns.amazonaws.com" }
        Action    = ["kms:GenerateDataKey*", "kms:Decrypt"]
        Resource  = "*"
        Condition = {
          StringEquals = { "aws:SourceAccount" = local.account_id }
        }
      },
      {
        # The site-down alarm publishes here. No condition, as for the main key (kms.tf says why).
        Sid       = "CloudWatchAlarmsPublishToTheAlertsTopic"
        Effect    = "Allow"
        Principal = { Service = "cloudwatch.amazonaws.com" }
        Action    = ["kms:Decrypt", "kms:GenerateDataKey*"]
        Resource  = "*"
      },
    ]
  })
}

resource "aws_kms_alias" "alerts_health" {
  count    = local.health_topic_separate ? 1 : 0
  provider = aws.us_east_1

  name          = "alias/roadmap-poc-alerts-health"
  target_key_id = aws_kms_key.alerts_health[0].key_id
}

resource "aws_sns_topic" "alerts_health" {
  count    = local.health_topic_separate ? 1 : 0
  provider = aws.us_east_1

  name              = "roadmap-poc-alerts-health"
  kms_master_key_id = aws_kms_key.alerts_health[0].arn
}

resource "aws_sns_topic_subscription" "alerts_health_email" {
  count    = local.health_topic_separate ? 1 : 0
  provider = aws.us_east_1

  topic_arn = aws_sns_topic.alerts_health[0].arn
  protocol  = "email"
  endpoint  = var.alert_email
}

# The API's request log line (Fastify's "request completed") carries res.statusCode and responseTime.
resource "aws_cloudwatch_log_metric_filter" "api_server_errors" {
  name           = "roadmap-poc-api-server-errors"
  log_group_name = local.api_log_group_name
  pattern        = "{ $.res.statusCode >= 500 }"

  metric_transformation {
    name      = "ApiServerErrors"
    namespace = local.metrics_namespace
    value     = "1"
    unit      = "Count"
  }
}

resource "aws_cloudwatch_log_metric_filter" "api_response_time" {
  name           = "roadmap-poc-api-response-time"
  log_group_name = local.api_log_group_name
  pattern        = "{ $.msg = \"request completed\" }"

  metric_transformation {
    name      = "ApiResponseTime"
    namespace = local.metrics_namespace
    value     = "$.responseTime"
    unit      = "Milliseconds"
  }
}

resource "aws_cloudwatch_metric_alarm" "api_5xx" {
  alarm_name          = "roadmap-poc-api-5xx"
  alarm_description   = "The API answered with a server error (5xx) five or more times in 5 minutes."
  namespace           = local.metrics_namespace
  metric_name         = "ApiServerErrors"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 5
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  ok_actions          = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "api_p95" {
  alarm_name          = "roadmap-poc-api-p95"
  alarm_description   = "The API's 95th percentile response time was over 500 ms for 15 minutes."
  namespace           = local.metrics_namespace
  metric_name         = "ApiResponseTime"
  extended_statistic  = "p95"
  period              = 300
  evaluation_periods  = 3
  datapoints_to_alarm = 3
  comparison_operator = "GreaterThanThreshold"
  threshold           = 500
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  ok_actions          = [aws_sns_topic.alerts.arn]
}

resource "aws_route53_health_check" "site" {
  type              = "HTTPS"
  fqdn              = var.domain
  port              = 443
  resource_path     = "/api/health"
  request_interval  = 30
  failure_threshold = 3
  enable_sni        = true

  tags = {
    Name = "roadmap-poc-site"
  }
}

resource "aws_cloudwatch_metric_alarm" "site_down" {
  provider = aws.us_east_1
  # Said twice on purpose: the alias picks the provider, and the region argument is what a plan-only test can read.
  region = "us-east-1"

  alarm_name          = "roadmap-poc-site-down"
  alarm_description   = "Route 53 could not reach /api/health over HTTPS for 2 minutes."
  namespace           = "AWS/Route53"
  metric_name         = "HealthCheckStatus"
  dimensions          = { HealthCheckId = aws_route53_health_check.site.id }
  statistic           = "Minimum"
  period              = 60
  evaluation_periods  = 2
  datapoints_to_alarm = 2
  comparison_operator = "LessThanThreshold"
  threshold           = 1
  treat_missing_data  = "breaching"
  alarm_actions       = [local.health_alarm_topic_arn]
  ok_actions          = [local.health_alarm_topic_arn]
}

resource "aws_cloudwatch_metric_alarm" "backup_missing" {
  alarm_name          = "roadmap-poc-backup-missing"
  alarm_description   = "No verified backup in 26 hours."
  namespace           = local.metrics_namespace
  metric_name         = "BackupVerified"
  statistic           = "Sum"
  period              = 3600
  evaluation_periods  = 26
  datapoints_to_alarm = 26
  comparison_operator = "LessThanThreshold"
  threshold           = 1
  treat_missing_data  = "breaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  ok_actions          = [aws_sns_topic.alerts.arn]
}

# The agent publishes disk_used_percent with exactly the dimensions path and fstype (logs.tf, user data).
resource "aws_cloudwatch_metric_alarm" "disk" {
  for_each = local.disk_alarm_paths

  alarm_name          = "roadmap-poc-disk-${each.key}"
  alarm_description   = "The disk at ${each.value} is over 80% full."
  namespace           = "CWAgent"
  metric_name         = "disk_used_percent"
  dimensions          = { path = each.value, fstype = "xfs" }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 2
  datapoints_to_alarm = 2
  comparison_operator = "GreaterThanThreshold"
  threshold           = 80
  treat_missing_data  = "breaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  ok_actions          = [aws_sns_topic.alerts.arn]
}
