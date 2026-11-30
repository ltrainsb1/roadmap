# The one customer-managed key: EBS, S3, ECR, SNS, SQS and the SSM SecureStrings all use it.
resource "aws_kms_key" "main" {
  description         = "roadmap-poc"
  enable_key_rotation = true

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AccountRoot"
        Effect    = "Allow"
        Principal = { AWS = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:root" }
        Action    = "kms:*"
        Resource  = "*"
      },
      {
        # The encrypted SNS topics and SQS queue. SES publishes to the SES topic, SNS delivers to the queue, and
        # CloudWatch alarms publish to the alerts topic (alarms.tf).
        Sid       = "SesAndSnsUseTheKeyForThisAccount"
        Effect    = "Allow"
        Principal = { Service = ["ses.amazonaws.com", "sns.amazonaws.com", "cloudwatch.amazonaws.com"] }
        Action    = ["kms:GenerateDataKey*", "kms:Decrypt"]
        Resource  = "*"
        Condition = {
          StringEquals = { "aws:SourceAccount" = data.aws_caller_identity.current.account_id }
        }
      },
      {
        # CloudWatch Logs encrypts the /roadmap-poc/* log groups (logs.tf). The encryption context pins it to them.
        Sid       = "CloudWatchLogsForTheProjectGroups"
        Effect    = "Allow"
        Principal = { Service = "logs.${var.region}.amazonaws.com" }
        Action    = ["kms:Encrypt*", "kms:Decrypt*", "kms:ReEncrypt*", "kms:GenerateDataKey*", "kms:Describe*"]
        Resource  = "*"
        Condition = {
          ArnLike = { "kms:EncryptionContext:aws:logs:arn" = "arn:aws:logs:${var.region}:${data.aws_caller_identity.current.account_id}:log-group:/roadmap-poc/*" }
        }
      },
    ]
  })
}

resource "aws_kms_alias" "main" {
  name          = "alias/roadmap-poc"
  target_key_id = aws_kms_key.main.key_id
}
