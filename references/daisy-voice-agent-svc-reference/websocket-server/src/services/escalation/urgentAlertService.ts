/* global setTimeout */
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'crypto';
import dayjs from 'dayjs';
import timezone from 'dayjs/plugin/timezone';
import utc from 'dayjs/plugin/utc';
import twilio from 'twilio';
import config from '../../config';
import { EscalationStatus } from '../../dtos/enum/EscalationStatus';
import { editHotelAlert } from '../../guestEscalations/guestEscalationService';
import { isSamePhone } from '../../lockbox/matching/callerMatch';
import { Escalation } from '../../models/Escalations';
import { Hotel } from '../../models/Hotel';
import { HotelConfiguration } from '../../models/HotelConfiguration';
import {
  UrgentAlert,
  UrgentAlertAttempt,
  UrgentAlertStatus,
} from '../../models/UrgentAlert';
import { EscalationRepository } from '../../repositories/EscalationRepository';
import { UrgentAlertRepository } from '../../repositories/UrgentAlertRepository';
import {
  CallForwardingConfiguration,
  TwilioConfiguration,
} from '../../types/hotelConfiguration';
import { KpiStat, KpiStatValue, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import { resolveOutboundSmsNumber } from '../../utils/outboundSmsNumber';
import {
  CallForwardingHelper,
  callForwardingHelper,
} from '../callForwarding/callForwardingHelper';
import { hotelService } from '../hotel/hotelService';
import { hotelConfigurationService } from '../hotelConfiguration/hotelConfigurationService';
import { notificationFactory } from '../notification/notificationFactory';
import smsService, {
  SMSNotificationService,
} from '../notification/smsNotificationService';
import { callForwardingConfigurationOf } from './emergencyPhoneAlertService';
import escalationService, { escalationAlertText } from './escalationService';
import {
  last4,
  roundSteps,
  urgentAlertCallTwiml,
  urgentAlertConfirmedTwiml,
  UrgentAlertDetails,
  urgentAlertEndedTwiml,
  urgentAlertRetryTwiml,
  UrgentAlertSettings,
  urgentAlertSettings,
  urgentAlertSmsText,
  UrgentAlertStep,
  urgentAlertSummary,
} from './urgentAlertPlan';

dayjs.extend(utc);
dayjs.extend(timezone);

/** Seconds an alert call rings before Twilio gives up on it. */
export const RING_SECONDS = 25;
/** An alert call is cut off after this long. */
export const CALL_MAX_SECONDS = 120;
/** How often, and for how long at most, Daisy waits for an alert call to end. */
export const CALL_POLL_MS = 5000;
export const CALL_WAIT_MS = 4 * 60 * 1000;
/**
 * A running alert is held by its Daisy task for this long past its last
 * saved step; after that the escalation reminders job picks it up again.
 * Between rounds nobody holds it, and whichever task claims it first when the
 * next round is due runs it.
 */
export const LEASE_MS = 10 * 60 * 1000;
/** The written handoff an alert follows must be at most this old. */
const ESCALATION_LOOKBACK_MS = 60 * 60 * 1000;

const FINAL_CALL_STATUSES = new Set([
  'completed',
  'busy',
  'no-answer',
  'failed',
  'canceled',
]);

export enum UrgentAlertSkip {
  /** The hotel hasn't set `call_forwarding_configuration.urgent_alert.enabled`. */
  NOT_ENABLED = 'not_enabled',
  /** The hotel has no Twilio account or sending number to call and text from. */
  NO_TWILIO = 'no_twilio_setup',
  /** The report came in on the hotel's own AI number: phoning from it would loop. */
  CALLER_IS_HOTEL_LINE = 'caller_is_hotel_line',
  /** An alert is already running for this conversation. */
  ALREADY_RUNNING = 'already_running',
}

export type UrgentAlertStartResult =
  | { success: true; started: true; alert_id: string }
  | { success: true; started: false; reason: UrgentAlertSkip };

export interface UrgentAlertRequest {
  sessionId: string | null;
  sessionType?: string;
  /** The caller's number on that session: read out and texted as the callback number. */
  callerNumber?: string | null;
  summary: string;
  guestName?: string | null;
  room?: string | null;
  /** The agent already tried a live transfer to the manager, and nobody answered. */
  transferAttempted: boolean;
}

/** Places and follows the alert calls. Twilio in production. */
export interface AlertPhone {
  placeCall(
    account: TwilioConfiguration,
    params: { from: string; to: string; twiml: string },
  ): Promise<string>;
  callStatus(account: TwilioConfiguration, callSid: string): Promise<string>;
}

export const twilioAlertPhone: AlertPhone = {
  async placeCall(account, params) {
    const client = twilio(account.twilioAccountSid, account.twilioAuthToken);
    const call = await client.calls.create({
      from: params.from,
      to: params.to,
      twiml: params.twiml,
      timeout: RING_SECONDS,
      timeLimit: CALL_MAX_SECONDS,
    });
    return call.sid;
  },
  async callStatus(account, callSid) {
    const client = twilio(account.twilioAccountSid, account.twilioAuthToken);
    return (await client.calls(callSid).fetch()).status;
  },
};

export interface UrgentAlertDeps {
  repository: Pick<
    UrgentAlertRepository,
    | 'create'
    | 'findById'
    | 'findActiveForSession'
    | 'claim'
    | 'findDueIds'
    | 'saveProgress'
    | 'finish'
    | 'setEscalation'
  >;
  escalations: Pick<
    EscalationRepository,
    'findById' | 'findEscalationBySessionId' | 'transitionStatus'
  >;
  /** Posts the written handoff when the agent's report has none yet. */
  createEscalation: (
    input: Pick<
      Escalation,
      'full_name' | 'phone_number' | 'message' | 'status' | 'session_id'
    >,
    hotel: Hotel,
    sessionType?: string,
  ) => Promise<Escalation | null>;
  getHotel: (hotelId: string) => Promise<Hotel>;
  getConfiguration: (hotelId: string) => Promise<HotelConfiguration | null>;
  forwarding: Pick<CallForwardingHelper, 'resolveForwardingNumber'>;
  phone: AlertPhone;
  sms: Pick<SMSNotificationService, 'sendMessage'>;
  /** Posts `text` in the hotel's alerts channel, as a reply to the handoff when there is one. */
  postNote: (
    hotel: Hotel,
    escalation: Escalation | null,
    text: string,
  ) => Promise<void>;
  editAlert: typeof editHotelAlert;
  publicUrl: () => string;
  secret: () => string;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function maskDigits(text: string): string {
  return text.replace(/\+?\d[\d\s().-]{5,}(\d{4})/g, '…$1');
}

/** The secret in an alert's press-1 link: only Daisy can make it. */
export function ackToken(secret: string, alertId: string): string {
  const key = createHash('sha256').update(`urgent-alert:${secret}`).digest();
  return createHmac('sha256', key).update(alertId).digest('hex');
}

function sameToken(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * `call_forwarding_configuration.urgent_alert` (see
 * {@link UrgentAlertConfiguration}): once the agent reports an urgent problem
 * that nobody took live, Daisy phones the manager on duty and the hotel's
 * backups in rounds, and texts them, until one presses 1 on a call or the
 * escalation is moved out of OPEN, or `max_minutes` pass. Each step is saved,
 * so a restart picks the alert up where it stopped (through
 * {@link UrgentAlertService.resumeDue}). Daisy dials only configured staff
 * numbers, never a number from the agent, and logs ids and last-4 digits only.
 */
export class UrgentAlertService {
  private readonly running = new Set<string>();

  constructor(private readonly deps: UrgentAlertDeps) {}

  async start(
    hotel: Hotel,
    configuration: HotelConfiguration | null,
    request: UrgentAlertRequest,
  ): Promise<UrgentAlertStartResult> {
    const forwarding = callForwardingConfigurationOf(configuration);
    const skip = (reason: UrgentAlertSkip): UrgentAlertStartResult => {
      logger.info('UrgentAlertService: not started', {
        hotelId: hotel.id,
        sessionId: request.sessionId,
        reason,
      });
      return { success: true, started: false, reason };
    };
    if (forwarding?.urgent_alert?.enabled !== true) {
      return skip(UrgentAlertSkip.NOT_ENABLED);
    }
    if (
      !configuration?.twilio_configuration ||
      !resolveOutboundSmsNumber(hotel, configuration)
    ) {
      return skip(UrgentAlertSkip.NO_TWILIO);
    }
    if (isSamePhone(request.callerNumber, hotel.assistant_phone_number)) {
      return skip(UrgentAlertSkip.CALLER_IS_HOTEL_LINE);
    }
    if (
      request.sessionId &&
      (await this.deps.repository.findActiveForSession(
        hotel.id,
        request.sessionId,
      ))
    ) {
      return skip(UrgentAlertSkip.ALREADY_RUNNING);
    }

    const summary = urgentAlertSummary(request.summary);
    const now = this.deps.now();
    const owner = randomUUID();
    // Saved, and held by this request, before the handoff is posted: a second
    // report of the same conversation finds it and starts nothing.
    const alert = await this.deps.repository.create({
      id: randomUUID(),
      hotel_id: hotel.id,
      session_id: request.sessionId,
      escalation_id: null,
      status: UrgentAlertStatus.ACTIVE,
      summary,
      guest_name: request.guestName?.trim() || null,
      room: request.room?.trim() || null,
      callback_number: request.callerNumber || null,
      transfer_attempted: request.transferAttempted,
      round: 1,
      step: 0,
      next_run_at: now,
      lease_until: new Date(now.getTime() + LEASE_MS),
      lease_owner: owner,
      acknowledged_at: null,
      acknowledged_by: null,
      attempts: [],
      created_at: now,
      updated_at: now,
    });
    if (!alert) return skip(UrgentAlertSkip.ALREADY_RUNNING);
    const escalation = await this.handoffFor(hotel, request, summary);
    if (escalation) {
      await this.deps.repository.setEscalation(alert.id, escalation.id);
    }
    logKpi({
      stat: KpiStat.EscalationUrgentAlertStarted,
      value: 1,
      contextName: 'UrgentAlertService.start',
      clientId: hotel.assistant_phone_number,
      contextId: alert.id,
    });
    logger.info('UrgentAlertService: started', {
      hotelId: hotel.id,
      alertId: alert.id,
      escalationId: escalation?.id ?? null,
    });
    void this.run(alert.id, owner);
    return { success: true, started: true, alert_id: alert.id };
  }

  /** Runs every active alert that is due and that no Daisy task holds. */
  async resumeDue(): Promise<number> {
    const ids = await this.deps.repository.findDueIds(this.deps.now());
    ids.forEach((id) => void this.run(id));
    return ids.length;
  }

  /**
   * Twilio's request after a key is pressed on an alert call. Null when the
   * link isn't one Daisy made (the caller answers 403); otherwise the TwiML
   * to play.
   */
  async acknowledge(
    alertId: string,
    token: string,
    digits: string | undefined,
    calledNumber: string | undefined,
  ): Promise<string | null> {
    if (!sameToken(token, ackToken(this.deps.secret(), alertId))) return null;
    const alert = await this.deps.repository.findById(alertId);
    if (!alert) return null;
    const hotel = await this.deps.getHotel(alert.hotel_id);
    const details = this.details(hotel, alert);
    const answerForEnded = (status: UrgentAlertStatus | undefined) =>
      status === UrgentAlertStatus.ACKNOWLEDGED
        ? urgentAlertConfirmedTwiml(details)
        : urgentAlertEndedTwiml();
    if (alert.status !== UrgentAlertStatus.ACTIVE) {
      return answerForEnded(alert.status);
    }
    if (digits !== '1') {
      return urgentAlertRetryTwiml(this.ackUrl(alertId) ?? '');
    }

    const who = await this.whoPressed(hotel, calledNumber);
    const finished = await this.deps.repository.finish(
      alert.id,
      UrgentAlertStatus.ACKNOWLEDGED,
      { acknowledged_by: who },
      this.deps.now(),
    );
    if (!finished) {
      return answerForEnded(
        (await this.deps.repository.findById(alert.id))?.status,
      );
    }

    logKpi({
      stat: KpiStat.EscalationUrgentAlertAcknowledged,
      value: 1,
      contextName: 'UrgentAlertService.acknowledge',
      clientId: hotel.assistant_phone_number,
      contextId: alert.id,
    });
    const escalation = await this.escalationOf(alert);
    if (escalation) {
      try {
        const moved = await this.deps.escalations.transitionStatus(
          escalation.id,
          [EscalationStatus.OPEN],
          EscalationStatus.IN_PROGRESS,
        );
        if (moved && escalation.external_message_id) {
          await this.deps.editAlert(
            hotel.id,
            escalation.external_message_id,
            `🟡 In progress: ${who} confirmed by phone\n\n${escalationAlertText(escalation)}`,
          );
        }
      } catch (error) {
        logger.warn('UrgentAlertService: handoff not moved to in progress', {
          alertId: alert.id,
          escalationId: escalation.id,
          error: maskDigits(errorMessage(error)),
        });
      }
    }
    await this.note(
      hotel,
      escalation,
      `✅ ${who} pressed 1 at ${this.localTime(hotel)} and is taking care of it. Daisy stopped calling.`,
    );
    return urgentAlertConfirmedTwiml(details);
  }

  /**
   * Runs the alert's rounds in this task, until it ends or another task holds
   * it. `heldBy`: the lease this task already holds.
   */
  async run(alertId: string, heldBy?: string): Promise<void> {
    if (this.running.has(alertId)) return;
    this.running.add(alertId);
    try {
      const owner = heldBy ?? randomUUID();
      let alert = heldBy
        ? await this.deps.repository.findById(alertId)
        : await this.claim(alertId, owner);
      if (!alert || alert.status !== UrgentAlertStatus.ACTIVE) return;
      const hotel = await this.deps.getHotel(alert.hotel_id);
      for (;;) {
        alert = await this.runRound(hotel, alert, owner);
        if (!alert) return;
        const wait = alert.next_run_at.getTime() - this.deps.now().getTime();
        if (wait > 0) await this.deps.sleep(wait);
        alert = await this.claim(alertId, owner);
        if (!alert) return;
      }
    } catch (error) {
      logger.error('UrgentAlertService: alert run failed', {
        alertId,
        error: maskDigits(errorMessage(error)),
      });
    } finally {
      this.running.delete(alertId);
    }
  }

  private claim(alertId: string, owner: string): Promise<UrgentAlert | null> {
    const now = this.deps.now();
    return this.deps.repository.claim(
      alertId,
      owner,
      now,
      new Date(now.getTime() + LEASE_MS),
    );
  }

  /**
   * What the next call needs, or null when the alert ended instead: switched
   * off, confirmed in the alerts channel, or out of time.
   */
  private async readyToCall(
    hotel: Hotel,
    alert: UrgentAlert,
    escalation: Escalation | null,
  ): Promise<{
    configuration: HotelConfiguration;
    forwarding: CallForwardingConfiguration;
    settings: UrgentAlertSettings;
    from: string;
    deadline: number;
  } | null> {
    const current = await this.deps.repository.findById(alert.id);
    if (current?.status !== UrgentAlertStatus.ACTIVE) return null;
    const configuration = await this.deps.getConfiguration(hotel.id);
    const forwarding = callForwardingConfigurationOf(configuration);
    const urgent = forwarding?.urgent_alert;
    const from = configuration
      ? resolveOutboundSmsNumber(hotel, configuration)
      : null;
    if (
      !configuration?.twilio_configuration ||
      !forwarding ||
      urgent?.enabled !== true ||
      !from
    ) {
      await this.stop(hotel, alert, escalation, 'switched off');
      return null;
    }
    if (await this.confirmedInChannel(hotel, alert, escalation)) return null;
    const settings = urgentAlertSettings(urgent);
    const deadline =
      new Date(alert.created_at).getTime() + settings.maxMinutes * 60000;
    if (this.deps.now().getTime() >= deadline) {
      await this.stop(hotel, alert, escalation, 'unanswered', settings);
      return null;
    }
    return { configuration, forwarding, settings, from, deadline };
  }

  /** One round from the alert's saved step. The alert to continue with, or null when it ended. */
  private async runRound(
    hotel: Hotel,
    alert: UrgentAlert,
    owner: string,
  ): Promise<UrgentAlert | null> {
    const escalation =
      (await this.escalationOf(alert)) ??
      (await this.relinkHandoff(hotel, alert));
    const ready = await this.readyToCall(hotel, alert, escalation);
    if (!ready) return null;
    const { configuration, forwarding, settings, from, deadline } = ready;

    // The round keeps the people and numbers it started with; changes apply from the next one.
    const steps = roundSteps(alert.round, settings, alert.transfer_attempted);
    const numbers: AlertNumbers = {
      manager: this.deps.forwarding.resolveForwardingNumber(
        forwarding,
        hotel.timezone,
      ),
      otherArea: await this.otherAreaManager(settings.otherAreaHotelId),
    };
    const attempts = [...alert.attempts];
    for (let step = alert.step; step < steps.length; step++) {
      if (
        step > alert.step &&
        !(await this.readyToCall(hotel, alert, escalation))
      ) {
        return null;
      }
      attempts.push(
        ...(await this.runStep(
          hotel,
          configuration,
          from,
          alert,
          steps[step],
          numbers,
          steps.slice(0, step).map((earlier) => earlier.target),
          async () =>
            (await this.readyToCall(hotel, alert, escalation)) !== null,
        )),
      );
      const now = this.deps.now();
      const saved = await this.deps.repository.saveProgress(alert.id, owner, {
        round: alert.round,
        step: step + 1,
        next_run_at: now,
        lease_until: new Date(now.getTime() + LEASE_MS),
        attempts,
      });
      // Ended (someone pressed 1, and that answer posted the note), or another task took it over.
      if (!saved) return null;
    }
    if (await this.confirmedInChannel(hotel, alert, escalation)) return null;

    const retryAt = this.deps.now().getTime() + settings.retryMinutes * 60000;
    const lastRound = retryAt >= deadline;
    const nextRunAt = new Date(Math.min(retryAt, deadline));
    const saved = await this.deps.repository.saveProgress(alert.id, owner, {
      round: alert.round + 1,
      step: 0,
      next_run_at: nextRunAt,
      lease_until: null,
      attempts,
    });
    if (!saved) return null;
    await this.note(
      hotel,
      escalation,
      roundNote(
        attempts.filter((attempt) => attempt.round === alert.round),
        dayjs(nextRunAt).tz(hotel.timezone).format('h:mm A'),
        lastRound,
      ),
    );
    return {
      ...alert,
      escalation_id: escalation?.id ?? alert.escalation_id,
      round: alert.round + 1,
      step: 0,
      next_run_at: nextRunAt,
      attempts,
    };
  }

  /** One call, and the text that comes with it: what was done, for the alert's log. */
  private async runStep(
    hotel: Hotel,
    configuration: HotelConfiguration,
    from: string,
    alert: UrgentAlert,
    step: UrgentAlertStep,
    numbers: AlertNumbers,
    earlierTargets: UrgentAlertStep['target'][],
    stillOn: () => Promise<boolean>,
  ): Promise<UrgentAlertAttempt[]> {
    const account = configuration.twilio_configuration as TwilioConfiguration;
    const details = this.details(hotel, alert);
    const { who, to } = contactFor(step, numbers);
    const attempt = (
      kind: 'call' | 'sms',
      outcome: string,
    ): UrgentAlertAttempt => ({
      at: this.deps.now().toISOString(),
      round: alert.round,
      kind,
      who,
      phone_last4: last4(to),
      outcome,
    });
    if (
      !to ||
      isSamePhone(to, hotel.assistant_phone_number) ||
      isSamePhone(to, from)
    ) {
      return [attempt('call', 'skipped: no number to call')];
    }
    if (calledEarlierInRound(step, to, numbers, earlierTargets)) {
      return [attempt('call', 'skipped: already called this round')];
    }

    const managerMissed = step.target !== 'manager';
    const ackUrl = this.ackUrl(alert.id);
    const done: UrgentAlertAttempt[] = [];
    if (step.text) {
      try {
        await this.deps.sms.sendMessage({
          recipient: to,
          content: {
            message: urgentAlertSmsText(
              details,
              alert.round,
              ackUrl !== null,
              managerMissed,
            ),
            from,
            twilioConfiguration: account,
          },
        });
        done.push(attempt('sms', 'sent'));
        this.kpi(hotel, alert, KpiStat.EscalationUrgentAlertSmsSent);
      } catch (error) {
        // The SMS service's errors can carry the whole payload, Twilio credentials included.
        logger.warn('UrgentAlertService: alert text not sent', {
          alertId: alert.id,
          error: error instanceof Error ? error.name : 'unknown',
        });
        done.push(attempt('sms', 'failed'));
        this.kpi(hotel, alert, KpiStat.EscalationUrgentAlertSmsFailed);
      }
      // Someone may have pressed 1, or the time ran out, while the text went.
      if (!(await stillOn())) return done;
    }
    try {
      const callSid = await this.deps.phone.placeCall(account, {
        from,
        to,
        twiml: urgentAlertCallTwiml(details, ackUrl, managerMissed),
      });
      this.kpi(hotel, alert, KpiStat.EscalationUrgentAlertCallPlaced);
      done.push(attempt('call', await this.finalStatus(account, callSid)));
    } catch (error) {
      this.kpi(hotel, alert, KpiStat.EscalationUrgentAlertCallFailed);
      done.push(attempt('call', `failed: ${maskDigits(errorMessage(error))}`));
    }
    return done;
  }

  private kpi(hotel: Hotel, alert: UrgentAlert, stat: KpiStatValue): void {
    logKpi({
      stat,
      value: 1,
      contextName: 'UrgentAlertService.runStep',
      clientId: hotel.assistant_phone_number,
      contextId: alert.id,
    });
  }

  /**
   * The handoff of an alert whose task stopped before linking it: the
   * conversation's newest one since the alert began, whatever its status, so
   * a handoff staff already closed still ends the alert.
   */
  private async relinkHandoff(
    hotel: Hotel,
    alert: UrgentAlert,
  ): Promise<Escalation | null> {
    if (!alert.session_id) return null;
    const since = new Date(alert.created_at).getTime() - ESCALATION_LOOKBACK_MS;
    const handoff = (
      (await this.deps.escalations.findEscalationBySessionId(
        alert.session_id,
      )) ?? []
    )
      .filter(
        (escalation) =>
          escalation.hotel_id === hotel.id &&
          new Date(escalation.created_at).getTime() >= since,
      )
      .sort(
        (a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
      )[0];
    if (!handoff) return null;
    await this.deps.repository.setEscalation(alert.id, handoff.id);
    return handoff;
  }

  private async finalStatus(
    account: TwilioConfiguration,
    callSid: string,
  ): Promise<string> {
    const giveUpAt = this.deps.now().getTime() + CALL_WAIT_MS;
    let status = 'queued';
    while (this.deps.now().getTime() < giveUpAt) {
      await this.deps.sleep(CALL_POLL_MS);
      status = await this.deps.phone.callStatus(account, callSid);
      if (FINAL_CALL_STATUSES.has(status)) return status;
    }
    return `${status} (stopped waiting)`;
  }

  /** The manager on duty at the hotel `urgent_alert.other_area_hotel_id` names, right now. */
  private async otherAreaManager(
    hotelId: string | null,
  ): Promise<AlertNumbers['otherArea']> {
    if (!hotelId) return null;
    try {
      const [other, configuration] = await Promise.all([
        this.deps.getHotel(hotelId),
        this.deps.getConfiguration(hotelId),
      ]);
      return {
        hotelName: other.name,
        phone: this.deps.forwarding.resolveForwardingNumber(
          callForwardingConfigurationOf(configuration),
          other.timezone,
        ),
      };
    } catch (error) {
      logger.warn("UrgentAlertService: other area's hotel not found", {
        hotelId,
        error: errorMessage(error),
      });
      return null;
    }
  }

  /** How the alerts channel names the person who pressed 1 on `calledNumber`. */
  private async whoPressed(
    hotel: Hotel,
    calledNumber: string | undefined,
  ): Promise<string> {
    const urgent = callForwardingConfigurationOf(
      await this.deps.getConfiguration(hotel.id),
    )?.urgent_alert;
    const backup = (urgent?.backup_contacts ?? []).find((contact) =>
      isSamePhone(contact.phone_number, calledNumber),
    );
    if (backup) return backup.name;
    const other = await this.otherAreaManager(
      urgent?.other_area_hotel_id || null,
    );
    const where =
      other?.phone && isSamePhone(other.phone, calledNumber)
        ? ` at ${other.hotelName}`
        : '';
    return `The manager on duty${where} (…${last4(calledNumber)})`;
  }

  /** True, and the alert ended, when someone moved the handoff out of OPEN. */
  private async confirmedInChannel(
    hotel: Hotel,
    alert: UrgentAlert,
    escalation: Escalation | null,
  ): Promise<boolean> {
    if (!escalation) return false;
    const current = await this.deps.escalations.findById(escalation.id);
    if (!current || current.status === EscalationStatus.OPEN) return false;
    const finished = await this.deps.repository.finish(
      alert.id,
      UrgentAlertStatus.ACKNOWLEDGED,
      { acknowledged_by: 'alerts channel' },
      this.deps.now(),
    );
    if (finished) {
      logKpi({
        stat: KpiStat.EscalationUrgentAlertAcknowledged,
        value: 1,
        contextName: 'UrgentAlertService.confirmedInChannel',
        clientId: hotel.assistant_phone_number,
        contextId: alert.id,
      });
      await this.note(
        hotel,
        current,
        '✅ Marked in progress in the alerts channel. Daisy stopped calling.',
      );
    }
    return true;
  }

  private async stop(
    hotel: Hotel,
    alert: UrgentAlert,
    escalation: Escalation | null,
    why: 'switched off' | 'unanswered',
    settings?: { maxMinutes: number },
  ): Promise<void> {
    const finished = await this.deps.repository.finish(
      alert.id,
      UrgentAlertStatus.STOPPED,
      {},
      this.deps.now(),
    );
    if (!finished) return;
    if (why === 'switched off') {
      logger.info('UrgentAlertService: stopped, the alert is switched off', {
        hotelId: hotel.id,
        alertId: alert.id,
      });
      return;
    }
    logKpi({
      stat: KpiStat.EscalationUrgentAlertUnanswered,
      value: 1,
      contextName: 'UrgentAlertService.stop',
      clientId: hotel.assistant_phone_number,
      contextId: alert.id,
    });
    await this.note(
      hotel,
      escalation,
      `⚠️ Nobody pressed 1 or marked this in progress in ${settings?.maxMinutes ?? ''} minutes, so Daisy stopped calling. The guest still needs a call back.`,
    );
  }

  /** The open handoff the agent posted for this conversation, or a new one with the report. */
  private async handoffFor(
    hotel: Hotel,
    request: UrgentAlertRequest,
    summary: string,
  ): Promise<Escalation | null> {
    const recentOpen = async (): Promise<Escalation | null> => {
      if (!request.sessionId) return null;
      const since = this.deps.now().getTime() - ESCALATION_LOOKBACK_MS;
      return (
        (
          (await this.deps.escalations.findEscalationBySessionId(
            request.sessionId,
          )) ?? []
        ).find(
          (escalation) =>
            escalation.hotel_id === hotel.id &&
            escalation.status === EscalationStatus.OPEN &&
            new Date(escalation.created_at).getTime() >= since,
        ) ?? null
      );
    };
    const recent = await recentOpen();
    if (recent) return recent;
    const created = await this.deps.createEscalation(
      {
        full_name: request.guestName?.trim() || 'Unknown',
        phone_number: request.callerNumber ?? '',
        message: `URGENT: ${summary}`,
        status: EscalationStatus.OPEN,
        session_id: request.sessionId as string,
      },
      hotel,
      request.sessionType,
    );
    // The handoff is saved before it is posted, so it exists even when posting failed.
    return created ?? (await recentOpen());
  }

  private async escalationOf(alert: UrgentAlert): Promise<Escalation | null> {
    return alert.escalation_id
      ? this.deps.escalations.findById(alert.escalation_id)
      : null;
  }

  private details(hotel: Hotel, alert: UrgentAlert): UrgentAlertDetails {
    return {
      hotelName: hotel.name,
      summary: alert.summary,
      guestName: alert.guest_name,
      room: alert.room,
      callbackNumber: alert.callback_number,
    };
  }

  private ackUrl(alertId: string): string | null {
    const base = this.deps.publicUrl().replace(/\/+$/, '');
    const secret = this.deps.secret();
    if (!base || !secret) return null;
    return `${base}/webhook/urgent-alert/${alertId}/ack?token=${ackToken(secret, alertId)}`;
  }

  private localTime(hotel: Hotel): string {
    return dayjs(this.deps.now()).tz(hotel.timezone).format('h:mm A');
  }

  private async note(
    hotel: Hotel,
    escalation: Escalation | null,
    text: string,
  ): Promise<void> {
    try {
      await this.deps.postNote(hotel, escalation, text);
    } catch (error) {
      logger.warn('UrgentAlertService: note not posted', {
        hotelId: hotel.id,
        error: errorMessage(error),
      });
    }
  }
}

/** The managers' numbers for one round. */
interface AlertNumbers {
  manager: string | null;
  otherArea: { hotelName: string; phone: string | null } | null;
}

function contactFor(
  step: UrgentAlertStep,
  numbers: AlertNumbers,
): { who: string; to: string | null } {
  if (step.target === 'backup') {
    return { who: step.contact.name, to: step.contact.phone_number };
  }
  if (step.target === 'other_area') {
    return {
      who: `manager on duty at ${numbers.otherArea?.hotelName ?? 'the other area'}`,
      to: numbers.otherArea?.phone ?? null,
    };
  }
  return { who: 'manager on duty', to: numbers.manager };
}

/**
 * True when a person called earlier in this round has this number (one person
 * covering two roles).
 */
function calledEarlierInRound(
  step: UrgentAlertStep,
  to: string,
  numbers: AlertNumbers,
  earlierTargets: UrgentAlertStep['target'][],
): boolean {
  if (step.target === 'manager') return false;
  if (earlierTargets.includes('manager') && isSamePhone(to, numbers.manager)) {
    return true;
  }
  return (
    step.target === 'backup' &&
    earlierTargets.includes('other_area') &&
    Boolean(numbers.otherArea?.phone) &&
    isSamePhone(to, numbers.otherArea?.phone)
  );
}

const CALL_OUTCOME_TEXT: Record<string, string> = {
  completed: 'answered or voicemail',
  'no-answer': 'no answer',
  busy: 'busy',
  failed: 'call failed',
  canceled: 'call canceled',
};

function callOutcomeText(outcome: string): string {
  return CALL_OUTCOME_TEXT[outcome] ?? outcome;
}

/** "📞 Called the manager on duty (…3593) 2 times, no answer; Heather (…3755), no answer. Texted them. Calling again at 1:35 AM …" */
export function roundNote(
  attempts: UrgentAlertAttempt[],
  nextAt: string,
  lastRound = false,
): string {
  const calls = new Map<string, { last4: string; outcomes: string[] }>();
  attempts
    .filter(
      (attempt) =>
        attempt.kind === 'call' && !attempt.outcome.startsWith('skipped'),
    )
    .forEach((attempt) => {
      const key = `${attempt.who}|${attempt.phone_last4}`;
      const entry = calls.get(key) ?? {
        last4: attempt.phone_last4,
        outcomes: [],
      };
      entry.outcomes.push(attempt.outcome);
      calls.set(key, entry);
    });
  const called = [...calls.entries()].map(([key, entry]) => {
    const who = key.split('|')[0];
    const times =
      entry.outcomes.length > 1 ? ` ${entry.outcomes.length} times` : '';
    const number = entry.last4 ? ` (…${entry.last4})` : '';
    const outcomes = [...new Set(entry.outcomes.map(callOutcomeText))];
    return `${who}${number}${times}: ${outcomes.join(', ')}`;
  });
  const texted = attempts.filter(
    (attempt) => attempt.kind === 'sms' && attempt.outcome === 'sent',
  ).length;
  const lines = [
    called.length
      ? `📞 Urgent alert: called ${called.join('; ')}. Nobody pressed 1.`
      : '📞 Urgent alert: nobody could be called.',
    texted
      ? `Texted ${texted === 1 ? '1 person' : `${texted} people`} the details.`
      : '',
    lastRound
      ? `No more calls: the alert ends at ${nextAt} unless someone presses 1 or marks this in progress.`
      : `Calling again at ${nextAt} unless someone presses 1 or marks this in progress.`,
  ];
  return lines.filter(Boolean).join(' ');
}

async function postNote(
  hotel: Hotel,
  escalation: Escalation | null,
  text: string,
): Promise<void> {
  if (!hotel.telegram_check_in_group_id) return;
  await notificationFactory
    .getChatService(hotel.notification_type)
    .sendMessage({
      recipient: hotel.telegram_check_in_group_id,
      content: {
        message: text,
        ...(escalation?.external_message_id
          ? { replyToMessageId: escalation.external_message_id }
          : {}),
      },
    });
}

async function createEscalation(
  input: Pick<
    Escalation,
    'full_name' | 'phone_number' | 'message' | 'status' | 'session_id'
  >,
  hotel: Hotel,
  sessionType?: string,
): Promise<Escalation | null> {
  try {
    return await escalationService.handleEscalation(
      input,
      hotel.assistant_phone_number,
      sessionType,
    );
  } catch (error) {
    logger.warn('UrgentAlertService: handoff not posted', {
      hotelId: hotel.id,
      error: maskDigits(errorMessage(error)),
    });
    return null;
  }
}

export const urgentAlertService = new UrgentAlertService({
  repository: new UrgentAlertRepository(),
  escalations: new EscalationRepository(),
  createEscalation,
  getHotel: (hotelId) => hotelService.getHotelById(hotelId),
  getConfiguration: (hotelId) =>
    hotelConfigurationService.getHotelConfigurationByHotelId(hotelId),
  forwarding: callForwardingHelper,
  phone: twilioAlertPhone,
  sms: smsService,
  postNote,
  editAlert: editHotelAlert,
  publicUrl: () => config.PUBLIC_URL,
  secret: () => config.ENCRYPTION_SECRET,
  now: () => new Date(),
  sleep: (ms) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms).unref();
    }),
});
