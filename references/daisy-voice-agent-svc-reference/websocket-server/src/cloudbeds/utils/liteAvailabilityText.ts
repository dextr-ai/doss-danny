import dayjs from 'dayjs';
import { formatCurrencyAmount } from '../../utils/helper';
import { CloudbedsQuotedRatePlan } from '../types';

/** Longest stay whose per-night base rates are spelled out in the lite availability text. */
export const LITE_NIGHTLY_RATES_MAX_NIGHTS = 14;

/**
 * "Friday, 2027-02-05". Voice and text agents read the lite text aloud and
 * can't reliably work out weekdays of future dates themselves (weekend
 * minimum stays, Friday events), so the text states them.
 */
export function liteStayDate(date: string): string {
  return `${dayjs(date).format('dddd')}, ${date}`;
}

/** "Friday 2027-02-05 $143.00, Saturday 2027-02-06 $152.00" — empty for one night or very long stays. */
function liteNightList(
  currency: string,
  stayDates: { date: string; rate_amount: number }[],
): string {
  if (
    stayDates.length < 2 ||
    stayDates.length > LITE_NIGHTLY_RATES_MAX_NIGHTS
  ) {
    return '';
  }
  return stayDates
    .map(
      (night) =>
        `${dayjs(night.date).format('dddd')} ${night.date} ${formatCurrencyAmount(currency, night.rate_amount)}`,
    )
    .join(', ');
}

/**
 * The nights in whole cents, the last night taking any rounding drift (under a
 * cent a night), so the listed nights add up to the base rate shown with them.
 * Cloudbeds can return sub-cent nightly rates (e.g. a percentage-off plan);
 * the base rate is the rounded sum, so rounding each night alone could be a
 * cent off. Display only: the base rate and totals are unchanged.
 */
function nightsAddingUpTo(
  baseRate: number,
  stayDates: { date: string; rate_amount: number }[],
): { date: string; rate_amount: number }[] {
  const cents = stayDates.map((night) => Math.round(night.rate_amount * 100));
  const drift =
    Math.round(baseRate * 100) - cents.reduce((sum, c) => sum + c, 0);
  if (drift === 0 || Math.abs(drift) >= stayDates.length) return stayDates;
  cents[cents.length - 1] += drift;
  return stayDates.map((night, i) => ({
    date: night.date,
    rate_amount: cents[i] / 100,
  }));
}

/** " Base rate per night: Friday 2027-02-05 $143.00, Saturday 2027-02-06 $152.00." — empty for one night or very long stays. */
export function liteNightlyRates(
  currency: string,
  stayDates: { date: string; rate_amount: number }[],
): string {
  const nights = liteNightList(currency, stayDates);
  return nights ? ` Base rate per night: ${nights}.` : '';
}

/**
 * " Friday night in this stay: yes." when a night of the stay (check-in day up
 * to, not including, check-out day) is a Friday. Agents quoting Friday-night
 * perks misread a Friday check-out as a Friday night even with the weekdays
 * spelled out, so the text states it.
 */
export function liteFridayNight(startDate: string, endDate: string): string {
  const nights = dayjs(endDate).diff(dayjs(startDate), 'day');
  const nightsBeforeFirstFriday = (5 - dayjs(startDate).day() + 7) % 7;
  return ` Friday night in this stay: ${nightsBeforeFirstFriday < nights ? 'yes' : 'no'}.`;
}

/**
 * " This is the hotel's 'Weekday Savings' rate (standard rate $300.00 before taxes and fees)."
 * — "(code APP10, standard rate …)" when the guest's promo code gave the
 * price, and " The 'Black & Gold' rate (code APP10) isn't lower for these
 * dates." when it didn't. Empty on the default plan with no code checked.
 */
export function liteRatePlanText(
  currency: string,
  ratePlan: Omit<CloudbedsQuotedRatePlan, 'rate_id'> | undefined,
): string {
  if (!ratePlan) return '';
  let text = '';
  if (ratePlan.rate_code) {
    const details = [
      ratePlan.promo_code && `code ${ratePlan.promo_code}`,
      ratePlan.standard_total != null &&
        `standard rate ${formatCurrencyAmount(currency, ratePlan.standard_total)} before taxes and fees`,
    ].filter(Boolean);
    text += ` This is the hotel's '${ratePlan.rate_code}' rate${details.length ? ` (${details.join(', ')})` : ''}.`;
  }
  const notApplied = ratePlan.promo_code_not_applied;
  if (notApplied) {
    text += notApplied.rate_code
      ? ` The '${notApplied.rate_code}' rate (code ${notApplied.promo_code}) isn't lower for these dates.`
      : ` The code ${notApplied.promo_code} has no rate for this room on these dates.`;
  }
  return text;
}

/** A priced rate plan as {@link liteRatePlanOptionsText} reads it. */
export interface LiteRatePlanOption {
  rate_plan: Pick<CloudbedsQuotedRatePlan, 'rate_code' | 'promo_code'>;
  pricing: {
    base_rate: number;
    taxes: number;
    fees: number;
    total_amount: number;
    amountCharged: number;
    stay_dates: { date: string; rate_amount: number }[];
  };
}

/**
 * `rate_code_config.quote_all_rate_plans`: " on these rates (standard rate
 * $476.00 before taxes and fees): 'Book Direct': base rate $428.40 (per night
 * before taxes and fees: Friday 2027-02-05 $214.20, Saturday 2027-02-06
 * $214.20), taxes of $X, fees of $Y, total of $Z, initial deposit $0.00.
 * 'Pay Now': …, initial deposit $W (the full amount). Send the chosen rate's
 * name as rate_code to book it." Each plan's nights are its own Cloudbeds
 * nightly rates, listed like {@link liteNightlyRates}, so agents never divide
 * a total to give a per-night price.
 */
export function liteRatePlanOptionsText(
  currency: string,
  options: LiteRatePlanOption[],
  standardTotal: number | null | undefined,
  isNoPayment: boolean,
): string {
  const money = (amount: number) => formatCurrencyAmount(currency, amount);
  const standard =
    standardTotal != null
      ? ` (standard rate ${money(standardTotal)} before taxes and fees)`
      : '';
  const lines = options.map(({ rate_plan, pricing }) => {
    const code = rate_plan.promo_code ? ` (code ${rate_plan.promo_code})` : '';
    const isFullAmount =
      pricing.amountCharged > 0 &&
      pricing.amountCharged >= pricing.total_amount - 0.005;
    const deposit = isNoPayment
      ? 'no payment required'
      : `initial deposit ${money(pricing.amountCharged)}${isFullAmount ? ' (the full amount)' : ''}`;
    const nights = liteNightList(
      currency,
      nightsAddingUpTo(pricing.base_rate, pricing.stay_dates),
    );
    const perNight = nights
      ? ` (per night before taxes and fees: ${nights})`
      : '';
    return ` '${rate_plan.rate_code ?? 'default'}'${code}: base rate ${money(pricing.base_rate)}${perNight}, taxes of ${money(pricing.taxes)}, fees of ${money(pricing.fees)}, total of ${money(pricing.total_amount)}, ${deposit}.`;
  });
  return ` on these rates${standard}:${lines.join('')} Send the chosen rate's name as rate_code to book it.`;
}
