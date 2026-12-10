export enum UrgentAlertStatus {
  ACTIVE = 'active',
  ACKNOWLEDGED = 'acknowledged',
  STOPPED = 'stopped',
}

/** One call or text of an urgent alert. Numbers are kept as their last 4 digits only. */
export interface UrgentAlertAttempt {
  at: string;
  round: number;
  kind: 'call' | 'sms';
  /** "manager on duty" or the backup contact's name. */
  who: string;
  phone_last4: string;
  /** Twilio's final call status or "sent"; "failed: <reason>" when Twilio refused. */
  outcome: string;
}

export interface UrgentAlert {
  id: string;
  hotel_id: string;
  session_id: string | null;
  escalation_id: string | null;
  status: UrgentAlertStatus;
  summary: string;
  guest_name: string | null;
  room: string | null;
  callback_number: string | null;
  transfer_attempted: boolean;
  round: number;
  step: number;
  next_run_at: Date;
  lease_until: Date | null;
  /** The Daisy task holding the lease: only it may save progress. */
  lease_owner: string | null;
  acknowledged_at: Date | null;
  acknowledged_by: string | null;
  attempts: UrgentAlertAttempt[];
  created_at: Date;
  updated_at: Date;
}
