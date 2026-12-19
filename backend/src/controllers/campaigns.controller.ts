import type { Request, Response } from 'express';
import type { CampaignsRepository } from '../repositories/campaigns.repository.js';
import type { AuthContext } from '../types/session.js';
import {
  assignFormadorSchema,
  campaignFormadorParamsSchema,
  createCampaignSchema,
  updateCampaignSchema,
  uuidParamSchema,
} from '../schemas/cohorts.schema.js';

export class CampaignsController {
  constructor(private readonly campaigns: CampaignsRepository) {}

  list = async (_request: Request, response: Response): Promise<void> => {
    const auth = response.locals['auth'] as AuthContext;
    const data = await this.campaigns.listCampaigns(auth.accessToken);
    response.status(200).json({ ok: true, data: { campaigns: data } });
  };

  create = async (request: Request, response: Response): Promise<void> => {
    const auth = response.locals['auth'] as AuthContext;
    const body = createCampaignSchema.parse(request.body);
    const campaign = await this.campaigns.createCampaign(
      auth.accessToken,
      auth.user.id,
      body,
    );
    response.status(201).json({ ok: true, data: { campaign } });
  };

  update = async (request: Request, response: Response): Promise<void> => {
    const auth = response.locals['auth'] as AuthContext;
    const { id } = uuidParamSchema.parse(request.params);
    const body = updateCampaignSchema.parse(request.body);
    const campaign = await this.campaigns.updateCampaign(auth.accessToken, id, body);
    response.status(200).json({ ok: true, data: { campaign } });
  };

  remove = async (request: Request, response: Response): Promise<void> => {
    const auth = response.locals['auth'] as AuthContext;
    const { id } = uuidParamSchema.parse(request.params);
    await this.campaigns.deleteCampaign(auth.accessToken, id);
    response.status(200).json({ success: true, data: { deleted: true }, message: 'Campaña eliminada' });
  };

  assignFormador = async (request: Request, response: Response): Promise<void> => {
    const auth = response.locals['auth'] as AuthContext;
    const { id } = uuidParamSchema.parse(request.params);
    const { formadorId } = assignFormadorSchema.parse(request.body);
    await this.campaigns.assignFormador(
      auth.accessToken,
      id,
      formadorId,
      auth.user.id,
    );
    response.status(200).json({ ok: true, data: { assigned: true } });
  };

  removeFormador = async (request: Request, response: Response): Promise<void> => {
    const auth = response.locals['auth'] as AuthContext;
    const { id, formadorId } = campaignFormadorParamsSchema.parse(request.params);
    await this.campaigns.removeFormador(auth.accessToken, id, formadorId);
    response.status(200).json({ ok: true, data: { removed: true } });
  };

  listFormadores = async (_request: Request, response: Response): Promise<void> => {
    const auth = response.locals['auth'] as AuthContext;
    const users = await this.campaigns.listDirectoryUsers(auth.accessToken, 'formador');
    response.status(200).json({ ok: true, data: { users } });
  };

  listAsesores = async (_request: Request, response: Response): Promise<void> => {
    const auth = response.locals['auth'] as AuthContext;
    const users = await this.campaigns.listDirectoryUsers(auth.accessToken, 'asesor');
    response.status(200).json({ ok: true, data: { users } });
  };
}
