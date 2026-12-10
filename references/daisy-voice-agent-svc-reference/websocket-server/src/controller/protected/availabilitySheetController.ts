import { Response } from 'express';
import { HotelConfigurationRepository } from '../../repositories/HotelConfigurationRepository';
import {
  availabilitySheetService,
  AvailabilitySheetService,
} from '../../services/agentTools/availabilitySheet/availabilitySheetService';
import { TextRows } from '../../services/agentTools/availabilitySheet/googleSheetEditor';
import {
  DateCheckInput,
  dateCheckService,
  DateCheckService,
} from '../../services/agentTools/dateCheck/dateCheckService';
import { SheetAccessError } from '../../services/agentTools/dateCheck/googleSheetReader';
import { AuthenticatedRequest } from '../../types/customRequest';
import { sheetIdFromUrl } from '../../utils/googleSheetUrl';
import { KpiStat, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import {
  availabilitySheetDateCheckSchema,
  availabilitySheetReadSchema,
  availabilitySheetWriteSchema,
} from '../../validators/agentToolsSchema';

type Ownership =
  | { ok: true; sheetId: string; sheetUrl: string }
  | { ok: false; error: string };

/**
 * POST /api/agent-tools/availability-sheet/* — for agents acting for one hotel
 * (Doss, with its Core token). The hotel comes from the token and the sheet is
 * that hotel's saved availability_sheet_url; a sheet_url, when sent, must be
 * that sheet, so a caller can never read or edit another hotel's sheet.
 */
export class AvailabilitySheetController {
  constructor(
    private sheets: AvailabilitySheetService = availabilitySheetService,
    private dateChecks: Pick<DateCheckService, 'check'> = dateCheckService,
    private hotelConfigs: Pick<
      HotelConfigurationRepository,
      'findByHotelId'
    > = new HotelConfigurationRepository(),
  ) {}

  read = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    const value = validate(availabilitySheetReadSchema, req.body, res);
    if (!value) return;
    const owned = await this.ownedSheet(req, value.sheet_url);
    if (!owned.ok) {
      res.status(403).json({ error: owned.error });
      return;
    }
    try {
      const tabs = await this.sheets.read(owned.sheetId);
      res.status(200).json({ sheet_url: owned.sheetUrl, tabs });
    } catch (err) {
      sendSheetError(res, 'read', err);
    }
  };

  write = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    const value = validate(availabilitySheetWriteSchema, req.body, res);
    if (!value) return;
    const owned = await this.ownedSheet(req, value.sheet_url);
    if (!owned.ok) {
      res.status(403).json({ error: owned.error });
      return;
    }
    const result = await this.sheets.write(
      owned.sheetId,
      value.tab as string,
      value.rows as TextRows,
    );
    res.status(result.ok ? 200 : result.status).json(result);
  };

  dateCheck = async (
    req: AuthenticatedRequest,
    res: Response,
  ): Promise<void> => {
    const value = validate(availabilitySheetDateCheckSchema, req.body, res);
    if (!value) return;
    const owned = await this.ownedSheet(req, value.sheet_url);
    if (!owned.ok) {
      res.status(403).json({ error: owned.error });
      return;
    }
    try {
      res.status(200).json(
        await this.dateChecks.check({
          ...value,
          sheet_url: owned.sheetUrl,
        } as unknown as DateCheckInput),
      );
    } catch (err) {
      logger.error('AvailabilitySheetController.dateCheck:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  private async ownedSheet(
    req: AuthenticatedRequest,
    sheetUrl: string | undefined,
  ): Promise<Ownership> {
    const hotelId = req.user?.hotel_id;
    let result: Ownership;
    if (!hotelId) {
      result = { ok: false, error: 'This token is not scoped to a hotel' };
    } else {
      const saved = (await this.hotelConfigs.findByHotelId(hotelId))
        ?.availability_sheet_url;
      const savedId = saved ? sheetIdFromUrl(saved) : null;
      if (!savedId) {
        result = {
          ok: false,
          error: 'No availability sheet is saved for this hotel',
        };
      } else if (sheetUrl != null && sheetIdFromUrl(sheetUrl) !== savedId) {
        result = {
          ok: false,
          error: "This is not the hotel's saved availability sheet",
        };
      } else {
        result = { ok: true, sheetId: savedId, sheetUrl: saved as string };
      }
    }
    if (!result.ok) {
      logger.warn(
        `availability-sheet refused for hotel ${hotelId ?? '(none)'}: ${result.error}`,
      );
      logKpi({
        stat: KpiStat.AgentToolsAvailabilitySheetAccessRefused,
        value: 1,
        contextName: 'AvailabilitySheetController',
        clientId: hotelId ?? undefined,
      });
    }
    return result;
  }
}

/** Validated body (unknown fields stripped), or null after sending a 400. */
function validate(
  schema: typeof availabilitySheetReadSchema,
  body: unknown,
  res: Response,
): { sheet_url?: string; [key: string]: unknown } | null {
  const { error, value } = schema.validate(body, {
    abortEarly: false,
    stripUnknown: true,
  });
  if (error) {
    res.status(400).json({
      error: 'Validation failed',
      details: error.details.map((d) => d.message),
    });
    return null;
  }
  return value;
}

function sendSheetError(res: Response, action: string, err: unknown): void {
  if (err instanceof SheetAccessError) {
    res.status(502).json({ error: err.message });
    return;
  }
  logger.error(`AvailabilitySheetController.${action}:`, err);
  res.status(502).json({ error: 'Google Sheets did not answer' });
}

export const availabilitySheetController = new AvailabilitySheetController();
