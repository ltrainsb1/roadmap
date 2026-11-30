# Plan-only tests with a mocked AWS provider: nothing here calls AWS.

mock_provider "aws" {
  mock_data "aws_iam_policy_document" {
    defaults = {
      json = "{}"
    }
  }
}

mock_provider "aws" {
  alias = "us_east_1"
}

override_data {
  target = data.aws_caller_identity.current
  values = {
    account_id = "111122223333"
  }
}

override_data {
  target = data.aws_ec2_instance_type_offerings.t4g_large
  values = {
    locations = ["us-east-1b", "us-east-1a"]
  }
}

override_data {
  target = data.aws_ssm_parameter.al2023_arm64
  values = {
    value = "ami-0123456789abcdef0"
  }
}

override_resource {
  target          = aws_kms_key.main
  override_during = plan
  values = {
    arn    = "arn:aws:kms:us-east-1:111122223333:key/11111111-2222-3333-4444-555555555555"
    key_id = "11111111-2222-3333-4444-555555555555"
  }
}

override_resource {
  target          = aws_sns_topic.alerts
  override_during = plan
  values = {
    arn = "arn:aws:sns:us-east-1:111122223333:roadmap-poc-alerts"
  }
}

override_resource {
  target          = aws_sns_topic.alerts_health
  override_during = plan
  values = {
    arn = "arn:aws:sns:us-east-1:111122223333:roadmap-poc-alerts-health"
  }
}

override_resource {
  target          = aws_kms_key.alerts_health
  override_during = plan
  values = {
    arn = "arn:aws:kms:us-east-1:111122223333:key/66666666-7777-8888-9999-000000000000"
  }
}

override_resource {
  target          = aws_route53_health_check.site
  override_during = plan
  values = {
    id = "11111111-aaaa-bbbb-cccc-222222222222"
  }
}

override_resource {
  target          = aws_ebs_volume.data
  override_during = plan
  values = {
    id = "vol-0abc123def4567890"
  }
}

variables {
  domain         = "roadmap.example.com"
  hosted_zone_id = "Z0123456789ABCDEFGHIJ"
  alert_email    = "alerts@example.com"
}

run "NFR_observability_six_log_groups_30_days_the_project_key" {
  command = plan

  assert {
    condition = (
      toset(keys(aws_cloudwatch_log_group.service)) == toset(["api", "worker", "pdf", "caddy", "clamav", "otel-collector"])
      && alltrue([for k, g in aws_cloudwatch_log_group.service : g.name == "/roadmap-poc/${k}"])
    )
    error_message = "There must be one log group per service, named /roadmap-poc/<service>, for exactly the six services (mongo's log stays on the server)."
  }

  assert {
    condition = alltrue([
      for g in values(aws_cloudwatch_log_group.service) :
      g.retention_in_days == 30 && g.kms_key_id == aws_kms_key.main.arn
    ])
    error_message = "Every log group must keep logs 30 days and use the project KMS key."
  }
}

run "NFR_observability_the_server_can_write_only_to_its_own_log_groups" {
  command = plan

  assert {
    condition = (
      length([for s in jsondecode(aws_iam_role_policy.server.policy).Statement : s if contains(s.Action, "logs:PutLogEvents")]) == 1
      && toset(one([for s in jsondecode(aws_iam_role_policy.server.policy).Statement : s.Resource if contains(s.Action, "logs:PutLogEvents")]))
      == toset(flatten([
        for n in ["api", "worker", "pdf", "caddy", "clamav", "otel-collector"] : [
          "arn:aws:logs:us-east-1:111122223333:log-group:/roadmap-poc/${n}",
          "arn:aws:logs:us-east-1:111122223333:log-group:/roadmap-poc/${n}:log-stream:*",
        ]
      ]))
    )
    error_message = "The log statement's resources must be exactly the six groups and their streams."
  }

  assert {
    condition = (
      alltrue([for s in jsondecode(aws_iam_role_policy.server.policy).Statement : !contains(s.Action, "logs:CreateLogGroup")])
      && toset(one([for s in jsondecode(aws_iam_role_policy.server.policy).Statement : s.Action if contains(s.Action, "logs:PutLogEvents")]))
      == toset(["logs:CreateLogStream", "logs:PutLogEvents"])
    )
    error_message = "The server must be allowed CreateLogStream and PutLogEvents only, never CreateLogGroup."
  }

  assert {
    condition = (
      toset(flatten([for s in jsondecode(aws_iam_role_policy.server.policy).Statement : s.Action if contains(s.Action, "xray:PutTraceSegments")]))
      == toset(["xray:PutTraceSegments", "xray:PutTelemetryRecords", "xray:GetSamplingRules", "xray:GetSamplingTargets", "xray:GetSamplingStatisticSummaries"])
      && flatten([for s in jsondecode(aws_iam_role_policy.server.policy).Statement : s.Resource if contains(s.Action, "xray:PutTraceSegments")]) == ["*"]
    )
    error_message = "The collector's X-Ray rights must be the five actions on *."
  }
}

run "NFR_observability_PutMetricData_is_limited_to_the_two_namespaces" {
  command = plan

  assert {
    condition = (
      length([for s in jsondecode(aws_iam_role_policy.server.policy).Statement : s if contains(s.Action, "cloudwatch:PutMetricData")]) == 1
      && one([for s in jsondecode(aws_iam_role_policy.server.policy).Statement : s.Action if contains(s.Action, "cloudwatch:PutMetricData")]) == ["cloudwatch:PutMetricData"]
      && one([for s in jsondecode(aws_iam_role_policy.server.policy).Statement : s.Resource if contains(s.Action, "cloudwatch:PutMetricData")]) == ["*"]
      && toset(one([for s in jsondecode(aws_iam_role_policy.server.policy).Statement : s.Condition.StringEquals["cloudwatch:namespace"] if contains(s.Action, "cloudwatch:PutMetricData")]))
      == toset(["CWAgent", "Roadmap/POC"])
    )
    error_message = "PutMetricData must be allowed only with cloudwatch:namespace in CWAgent and Roadmap/POC."
  }
}

run "NFR_observability_the_key_lets_CloudWatch_Logs_use_it_only_for_roadmap_poc_groups" {
  command = plan

  assert {
    condition = (
      length([for s in jsondecode(aws_kms_key.main.policy).Statement : s if s.Sid == "CloudWatchLogsForTheProjectGroups"]) == 1
      && one([for s in jsondecode(aws_kms_key.main.policy).Statement : s.Principal.Service if s.Sid == "CloudWatchLogsForTheProjectGroups"]) == "logs.us-east-1.amazonaws.com"
      && toset(one([for s in jsondecode(aws_kms_key.main.policy).Statement : s.Action if s.Sid == "CloudWatchLogsForTheProjectGroups"]))
      == toset(["kms:Encrypt*", "kms:Decrypt*", "kms:ReEncrypt*", "kms:GenerateDataKey*", "kms:Describe*"])
      && one([for s in jsondecode(aws_kms_key.main.policy).Statement : s.Condition.ArnLike["kms:EncryptionContext:aws:logs:arn"] if s.Sid == "CloudWatchLogsForTheProjectGroups"])
      == "arn:aws:logs:us-east-1:111122223333:log-group:/roadmap-poc/*"
    )
    error_message = "The key policy must let logs.<region>.amazonaws.com use the key only for /roadmap-poc/* log groups."
  }
}

run "NFR_observability_user_data_installs_the_CloudWatch_agent" {
  command = plan

  assert {
    condition     = strcontains(aws_instance.server.user_data, "dnf install -y docker amazon-cloudwatch-agent")
    error_message = "User data must install the CloudWatch agent with Docker."
  }
}

run "NFR_observability_errors_and_latency_alarms_match_the_PRD" {
  command = plan

  assert {
    condition = (
      aws_cloudwatch_metric_alarm.api_5xx.metric_name == "ApiServerErrors"
      && aws_cloudwatch_metric_alarm.api_5xx.namespace == "Roadmap/POC"
      && aws_cloudwatch_metric_alarm.api_5xx.statistic == "Sum"
      && aws_cloudwatch_metric_alarm.api_5xx.period == 300
      && aws_cloudwatch_metric_alarm.api_5xx.evaluation_periods == 1
      && aws_cloudwatch_metric_alarm.api_5xx.comparison_operator == "GreaterThanOrEqualToThreshold"
      && aws_cloudwatch_metric_alarm.api_5xx.threshold == 5
      && aws_cloudwatch_metric_alarm.api_5xx.treat_missing_data == "notBreaching"
    )
    error_message = "The 5xx alarm must be Sum over 300 s, 1 period, >= 5, missing data not breaching."
  }

  assert {
    condition = (
      aws_cloudwatch_metric_alarm.api_p95.metric_name == "ApiResponseTime"
      && aws_cloudwatch_metric_alarm.api_p95.extended_statistic == "p95"
      && aws_cloudwatch_metric_alarm.api_p95.period == 300
      && aws_cloudwatch_metric_alarm.api_p95.evaluation_periods == 3
      && aws_cloudwatch_metric_alarm.api_p95.datapoints_to_alarm == 3
      && aws_cloudwatch_metric_alarm.api_p95.comparison_operator == "GreaterThanThreshold"
      && aws_cloudwatch_metric_alarm.api_p95.threshold == 500
      && aws_cloudwatch_metric_alarm.api_p95.treat_missing_data == "notBreaching"
    )
    error_message = "The latency alarm must be p95 over 300 s, 3 of 3, > 500 ms, missing data not breaching."
  }

  assert {
    condition = (
      aws_cloudwatch_log_metric_filter.api_server_errors.log_group_name == "/roadmap-poc/api"
      && aws_cloudwatch_log_metric_filter.api_server_errors.pattern == "{ $.res.statusCode >= 500 }"
      && one(aws_cloudwatch_log_metric_filter.api_server_errors.metric_transformation).name == "ApiServerErrors"
      && one(aws_cloudwatch_log_metric_filter.api_server_errors.metric_transformation).namespace == "Roadmap/POC"
      && one(aws_cloudwatch_log_metric_filter.api_server_errors.metric_transformation).value == "1"
      && one(aws_cloudwatch_log_metric_filter.api_server_errors.metric_transformation).unit == "Count"
      && aws_cloudwatch_log_metric_filter.api_response_time.log_group_name == "/roadmap-poc/api"
      && aws_cloudwatch_log_metric_filter.api_response_time.pattern == "{ $.msg = \"request completed\" }"
      && one(aws_cloudwatch_log_metric_filter.api_response_time.metric_transformation).name == "ApiResponseTime"
      && one(aws_cloudwatch_log_metric_filter.api_response_time.metric_transformation).namespace == "Roadmap/POC"
      && one(aws_cloudwatch_log_metric_filter.api_response_time.metric_transformation).value == "$.responseTime"
      && one(aws_cloudwatch_log_metric_filter.api_response_time.metric_transformation).unit == "Milliseconds"
    )
    error_message = "Both metric filters must read /roadmap-poc/api with the PRD's patterns, values and units."
  }
}

run "NFR_availability_the_site_down_alarm_watches_the_health_check_from_us_east_1" {
  command = plan

  assert {
    condition = (
      aws_route53_health_check.site.type == "HTTPS"
      && aws_route53_health_check.site.fqdn == "roadmap.example.com"
      && aws_route53_health_check.site.port == 443
      && aws_route53_health_check.site.resource_path == "/api/health"
      && aws_route53_health_check.site.request_interval == 30
      && aws_route53_health_check.site.failure_threshold == 3
      && aws_route53_health_check.site.enable_sni == true
    )
    error_message = "The health check must be HTTPS on the domain, port 443, /api/health, every 30 s, 3 failures, with SNI."
  }

  assert {
    condition = (
      aws_cloudwatch_metric_alarm.site_down.region == "us-east-1"
      && aws_cloudwatch_metric_alarm.site_down.namespace == "AWS/Route53"
      && aws_cloudwatch_metric_alarm.site_down.metric_name == "HealthCheckStatus"
      && aws_cloudwatch_metric_alarm.site_down.dimensions == tomap({ HealthCheckId = aws_route53_health_check.site.id })
      && aws_cloudwatch_metric_alarm.site_down.statistic == "Minimum"
      && aws_cloudwatch_metric_alarm.site_down.period == 60
      && aws_cloudwatch_metric_alarm.site_down.evaluation_periods == 2
      && aws_cloudwatch_metric_alarm.site_down.datapoints_to_alarm == 2
      && aws_cloudwatch_metric_alarm.site_down.comparison_operator == "LessThanThreshold"
      && aws_cloudwatch_metric_alarm.site_down.threshold == 1
      && aws_cloudwatch_metric_alarm.site_down.treat_missing_data == "breaching"
    )
    error_message = "The site-down alarm must watch the health check's HealthCheckStatus (Minimum, 60 s, 2 of 2, < 1) from us-east-1, and breach on missing data."
  }
}

run "NFR_backups_no_verified_backup_for_26_hours_alarms" {
  command = plan

  assert {
    condition = (
      aws_cloudwatch_metric_alarm.backup_missing.namespace == "Roadmap/POC"
      && aws_cloudwatch_metric_alarm.backup_missing.metric_name == "BackupVerified"
      && aws_cloudwatch_metric_alarm.backup_missing.statistic == "Sum"
      && aws_cloudwatch_metric_alarm.backup_missing.period == 3600
      && aws_cloudwatch_metric_alarm.backup_missing.evaluation_periods == 26
      && aws_cloudwatch_metric_alarm.backup_missing.datapoints_to_alarm == 26
      && aws_cloudwatch_metric_alarm.backup_missing.comparison_operator == "LessThanThreshold"
      && aws_cloudwatch_metric_alarm.backup_missing.threshold == 1
      && aws_cloudwatch_metric_alarm.backup_missing.treat_missing_data == "breaching"
    )
    error_message = "The backup alarm must be Sum of BackupVerified over 3600 s, 26 of 26, < 1, breaching on missing data."
  }
}

run "NFR_observability_both_disks_alarm_over_80_percent" {
  command = plan

  assert {
    condition = (
      toset(keys(aws_cloudwatch_metric_alarm.disk)) == toset(["root", "data"])
      && aws_cloudwatch_metric_alarm.disk["root"].alarm_name == "roadmap-poc-disk-root"
      && aws_cloudwatch_metric_alarm.disk["data"].alarm_name == "roadmap-poc-disk-data"
      && aws_cloudwatch_metric_alarm.disk["root"].dimensions == tomap({ path = "/", fstype = "xfs" })
      && aws_cloudwatch_metric_alarm.disk["data"].dimensions == tomap({ path = "/srv/mongo", fstype = "xfs" })
      && alltrue([
        for a in values(aws_cloudwatch_metric_alarm.disk) :
        a.namespace == "CWAgent" && a.metric_name == "disk_used_percent" && a.statistic == "Maximum"
        && a.period == 300 && a.evaluation_periods == 2 && a.datapoints_to_alarm == 2
        && a.comparison_operator == "GreaterThanThreshold" && a.threshold == 80 && a.treat_missing_data == "breaching"
      ])
    )
    error_message = "Both disk alarms must watch disk_used_percent (path and fstype xfs), Maximum over 300 s, 2 of 2, > 80, breaching."
  }
}

run "NFR_observability_every_alarm_notifies_on_alarm_and_on_recovery" {
  command = plan

  assert {
    condition = alltrue([
      for a in concat(
        [
          aws_cloudwatch_metric_alarm.api_5xx,
          aws_cloudwatch_metric_alarm.api_p95,
          aws_cloudwatch_metric_alarm.site_down,
          aws_cloudwatch_metric_alarm.backup_missing,
        ],
        values(aws_cloudwatch_metric_alarm.disk),
      ) :
      length(a.alarm_actions) > 0 && a.alarm_actions == a.ok_actions
    ])
    error_message = "Every alarm must have the same non-empty alarm_actions and ok_actions."
  }

  assert {
    condition = (
      aws_sns_topic.alerts.name == "roadmap-poc-alerts"
      && aws_sns_topic.alerts.kms_master_key_id == aws_kms_key.main.arn
      && aws_sns_topic_subscription.alerts_email.protocol == "email"
      && aws_sns_topic_subscription.alerts_email.endpoint == "alerts@example.com"
    )
    error_message = "The alerts topic must be encrypted with the main key and emailed to alert_email."
  }

  # In the default region (us-east-1) all six alarms notify the one alerts topic, on alarm and on recovery.
  assert {
    condition = alltrue([
      for a in concat(
        [
          aws_cloudwatch_metric_alarm.api_5xx,
          aws_cloudwatch_metric_alarm.api_p95,
          aws_cloudwatch_metric_alarm.site_down,
          aws_cloudwatch_metric_alarm.backup_missing,
        ],
        values(aws_cloudwatch_metric_alarm.disk),
      ) :
      a.alarm_actions == toset([aws_sns_topic.alerts.arn]) && a.ok_actions == toset([aws_sns_topic.alerts.arn])
    ])
    error_message = "In the default region, each of the six alarms must notify exactly aws_sns_topic.alerts on alarm and on recovery."
  }
}

# AWS documents the key policy for alarms that publish to an encrypted topic as a statement for
# cloudwatch.amazonaws.com with no condition; it doesn't say CloudWatch sends aws:SourceAccount on that call. So
# CloudWatch gets a statement of its own on both keys, and SES and SNS keep theirs, conditioned on this account.
run "NFR_observability_both_keys_let_CloudWatch_alarms_publish_with_no_condition" {
  command = plan

  # Away from us-east-1, so the health topic's key exists too.
  variables {
    region = "eu-west-1"
  }

  assert {
    condition = alltrue([
      for policy in [jsondecode(aws_kms_key.main.policy), jsondecode(aws_kms_key.alerts_health[0].policy)] : (
        length([for s in policy.Statement : s if contains(flatten([try(s.Principal.Service, [])]), "cloudwatch.amazonaws.com")]) == 1
        && alltrue([
          for s in policy.Statement : (
            s.Effect == "Allow"
            && s.Principal.Service == "cloudwatch.amazonaws.com"
            && toset(s.Action) == toset(["kms:Decrypt", "kms:GenerateDataKey*"])
            && s.Resource == "*"
            && try(s.Condition, null) == null
          ) if contains(flatten([try(s.Principal.Service, [])]), "cloudwatch.amazonaws.com")
        ])
      )
    ])
    error_message = "Each key must have exactly one statement for cloudwatch.amazonaws.com: kms:Decrypt and kms:GenerateDataKey* on *, with no condition."
  }

  assert {
    condition = (
      toset(one([for s in jsondecode(aws_kms_key.main.policy).Statement : s.Principal.Service if s.Sid == "SesAndSnsUseTheKeyForThisAccount"]))
      == toset(["ses.amazonaws.com", "sns.amazonaws.com"])
      && one([for s in jsondecode(aws_kms_key.main.policy).Statement : s.Condition.StringEquals["aws:SourceAccount"] if s.Sid == "SesAndSnsUseTheKeyForThisAccount"])
      == "111122223333"
      && one([for s in jsondecode(aws_kms_key.alerts_health[0].policy).Statement : s.Principal.Service if s.Sid == "SnsUsesTheKeyForThisAccount"])
      == "sns.amazonaws.com"
      && one([for s in jsondecode(aws_kms_key.alerts_health[0].policy).Statement : s.Condition.StringEquals["aws:SourceAccount"] if s.Sid == "SnsUsesTheKeyForThisAccount"])
      == "111122223333"
    )
    error_message = "SES and SNS (main key) and SNS (health key) must keep their statements conditioned on aws:SourceAccount."
  }
}

run "NFR_observability_us_east_1_uses_one_topic" {
  command = plan

  variables {
    region = "us-east-1"
  }

  assert {
    condition     = length(aws_sns_topic.alerts_health) == 0 && length(aws_kms_key.alerts_health) == 0
    error_message = "In us-east-1 there must be no separate health topic or key."
  }

  assert {
    condition     = local.health_alarm_topic_arn == aws_sns_topic.alerts.arn
    error_message = "In us-east-1 the site-down alarm must use the main alerts topic."
  }
}

run "NFR_observability_another_region_gets_its_own_encrypted_us_east_1_topic" {
  command = plan

  variables {
    region = "eu-west-1"
  }

  assert {
    condition = (
      length(aws_sns_topic.alerts_health) == 1
      && aws_sns_topic.alerts_health[0].name == "roadmap-poc-alerts-health"
      && aws_sns_topic.alerts_health[0].kms_master_key_id == aws_kms_key.alerts_health[0].arn
      && aws_kms_key.alerts_health[0].enable_key_rotation == true
      && aws_sns_topic_subscription.alerts_health_email[0].endpoint == "alerts@example.com"
    )
    error_message = "Away from us-east-1 there must be an encrypted (rotating key) roadmap-poc-alerts-health topic with an email subscription."
  }

  assert {
    condition = (
      one(aws_cloudwatch_metric_alarm.site_down.alarm_actions) == aws_sns_topic.alerts_health[0].arn
      && one(aws_cloudwatch_metric_alarm.site_down.ok_actions) == aws_sns_topic.alerts_health[0].arn
    )
    error_message = "The site-down alarm must use the us-east-1 health topic."
  }
}

run "NFR_observability_a_bad_alert_email_is_rejected" {
  command = plan

  variables {
    alert_email = "not an email"
  }

  expect_failures = [var.alert_email]
}
