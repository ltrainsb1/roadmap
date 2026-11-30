# Plan-only tests with a mocked AWS provider: nothing here calls AWS.

mock_provider "aws" {
  mock_data "aws_iam_policy_document" {
    defaults = {
      json = "{}"
    }
  }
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
  target          = aws_ebs_volume.data
  override_during = plan
  values = {
    id = "vol-0abc123def4567890"
  }
}

variables {
  domain         = "roadmap.example.com"
  hosted_zone_id = "Z0123456789ABCDEFGHIJ"
}

run "NFR_observability_seven_log_groups_30_days_the_project_key" {
  command = plan

  assert {
    condition = (
      toset(keys(aws_cloudwatch_log_group.service)) == toset(["api", "worker", "pdf", "caddy", "clamav", "mongo", "otel-collector"])
      && alltrue([for k, g in aws_cloudwatch_log_group.service : g.name == "/roadmap-poc/${k}"])
    )
    error_message = "There must be one log group per service, named /roadmap-poc/<service>, for exactly the seven services."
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
        for n in ["api", "worker", "pdf", "caddy", "clamav", "mongo", "otel-collector"] : [
          "arn:aws:logs:us-east-1:111122223333:log-group:/roadmap-poc/${n}",
          "arn:aws:logs:us-east-1:111122223333:log-group:/roadmap-poc/${n}:log-stream:*",
        ]
      ]))
    )
    error_message = "The log statement's resources must be exactly the seven groups and their streams."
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
