export interface CallSummary {
  calls: {
    total: number;
    duration_seconds: number;
    raw_duration_seconds: number;
  };
}

export interface ConversationSummary {
  total_conversations: number;
  total_duration: number;
  total_raw_duration: number;
}
