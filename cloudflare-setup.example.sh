# Copy this file to ~/.pi/agent/cloudflare-setup.sh, fill in values, then source it before starting pi:
#   cp ~/.pi/agent/cloudflare-setup.example.sh ~/.pi/agent/cloudflare-setup.sh
#   chmod 600 ~/.pi/agent/cloudflare-setup.sh
#   $EDITOR ~/.pi/agent/cloudflare-setup.sh
#   source ~/.pi/agent/cloudflare-setup.sh
#   pi

# Create an API token at:
# https://dash.cloudflare.com/profile/api-tokens
# Recommended: use a scoped token with only the permissions/resources you need.
export CLOUDFLARE_API_TOKEN="paste-token-here"

# Optional but useful for Wrangler and common API calls:
export CLOUDFLARE_ACCOUNT_ID="paste-account-id-here"

# Optional, only if you also want Pi to use Cloudflare AI Gateway as a model provider:
# export CLOUDFLARE_GATEWAY_ID="paste-ai-gateway-slug-here"
