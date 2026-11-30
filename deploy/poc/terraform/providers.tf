provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project     = "roadmap"
      Environment = "poc"
    }
  }
}

# Route 53 publishes health-check metrics only in us-east-1, so the site-down alarm (and, away from us-east-1, its
# topic and key) is created through this alias.
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"

  default_tags {
    tags = {
      Project     = "roadmap"
      Environment = "poc"
    }
  }
}
