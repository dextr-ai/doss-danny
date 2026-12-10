// Models for DOSS's typed edits. Claude through the direct Anthropic key (see README).
retry_policy EditRetry {
  max_retries 2
  strategy {
    type exponential_backoff
  }
}

client<llm> Editor {
  provider anthropic
  retry_policy EditRetry
  options {
    model "claude-opus-5-5"
    api_key env.ANTHROPIC_API_KEY
    max_tokens 8000
  }
}
