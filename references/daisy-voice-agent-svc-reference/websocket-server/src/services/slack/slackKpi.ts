import { KpiStatValue, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import { findHotelByChannel, SlackHotelLookup } from './slackTokenResolver';

/**
 * Slack only knows the channel, so the hotel for the `clientId` dimension is
 * found through the hotel's chat ID columns. A failed lookup leaves the metric
 * unattributed instead of failing the message.
 */
export async function logSlackKpi(args: {
  stat: KpiStatValue;
  contextName: string;
  channelId: string;
  hotels: SlackHotelLookup;
}): Promise<void> {
  const { stat, contextName, channelId, hotels } = args;
  let clientId: string | undefined;
  try {
    const hotel = await findHotelByChannel(hotels, channelId);
    clientId = hotel?.assistant_phone_number;
  } catch (error) {
    logger.warn(
      `logSlackKpi: Could not resolve hotel for channel ${channelId}: ${(error as Error).message}`,
    );
  }
  logKpi({ stat, value: 1, contextName, clientId });
}
