import { z } from 'zod';
import { createUserDataClient } from '../config/supabase.js';
import { AppError } from '../errors/app-error.js';
import type { Environment } from '../schemas/env.schema.js';
import type {
  CreateCampaignInput,
  UpdateCampaignInput,
} from '../schemas/cohorts.schema.js';

export interface CampaignFormadorSummary {
  id: string;
  firstName: string | null;
  lastName: string | null;
  avatarUrl: string | null;
  roleName: string | null;
}

export interface CampaignRecord {
  id: string;
  name: string;
  description: string | null;
  isActive: boolean;
  createdBy: string | null;
  createdAt: string;
  formadores: CampaignFormadorSummary[];
}

export interface DirectoryUserRecord {
  id: string;
  firstName: string | null;
  lastName: string | null;
  avatarUrl: string | null;
}

const campaignRowSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  is_active: z.boolean(),
  created_by: z.uuid().nullable(),
  created_at: z.string(),
});

const campaignFormadorRowSchema = z.object({
  campaign_id: z.uuid(),
  user_id: z.uuid(),
  first_name: z.string().nullable(),
  last_name: z.string().nullable(),
  avatar_url: z.string().nullable(),
  role_name: z.string().nullable(),
});

const directoryRowSchema = z.array(
  z.object({
    user_id: z.uuid(),
    first_name: z.string().nullable(),
    last_name: z.string().nullable(),
    avatar_url: z.string().nullable(),
  }),
);

function mapCampaignError(error: { code?: string; message?: string }) {
  if (error.code === '23505') {
    return new AppError(409, 'CAMPAIGN_DUPLICATE', 'Ya existe una campaña con ese nombre.');
  }
  if (error.code === '42501') {
    return new AppError(403, 'FORBIDDEN', 'No tienes permiso para esta operación.');
  }
  return new AppError(503, 'CAMPAIGN_DB_ERROR', error.message || 'Error consultando campañas.');
}

export class CampaignsRepository {
  constructor(private readonly config: Environment) {}

  async listCampaigns(accessToken: string): Promise<CampaignRecord[]> {
    const client = createUserDataClient(this.config, accessToken);
    const [campaignsRes, assignmentsRes] = await Promise.all([
      client
        .from('campaigns')
        .select('id,name,description,is_active,created_by,created_at')
        .order('created_at', { ascending: false }),
      client.rpc('campaign_list_members'),
    ]);

    if (campaignsRes.error) throw mapCampaignError(campaignsRes.error);
    const rows = z.array(campaignRowSchema).parse(campaignsRes.data ?? []);
    const formadoresByCampaign = new Map<string, CampaignFormadorSummary[]>();

    if (!assignmentsRes.error && Array.isArray(assignmentsRes.data)) {
      const parsedAssignments = z.array(campaignFormadorRowSchema).safeParse(assignmentsRes.data);
      if (parsedAssignments.success) {
        for (const row of parsedAssignments.data) {
          const list = formadoresByCampaign.get(row.campaign_id) ?? [];
          list.push({
            id: row.user_id,
            firstName: row.first_name,
            lastName: row.last_name,
            avatarUrl: row.avatar_url,
            roleName: row.role_name,
          });
          formadoresByCampaign.set(row.campaign_id, list);
        }
      }
    }

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      isActive: row.is_active,
      createdBy: row.created_by,
      createdAt: row.created_at,
      formadores: formadoresByCampaign.get(row.id) ?? [],
    }));
  }

  async createCampaign(
    accessToken: string,
    userId: string,
    input: CreateCampaignInput,
  ): Promise<CampaignRecord> {
    const client = createUserDataClient(this.config, accessToken);
    const { data, error } = await client
      .from('campaigns')
      .insert({
        name: input.name,
        description: input.description ?? null,
        is_active: input.isActive ?? true,
        created_by: userId,
      })
      .select('id,name,description,is_active,created_by,created_at')
      .single();

    if (error || !data) throw mapCampaignError(error ?? {});
    const row = campaignRowSchema.parse(data);
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      isActive: row.is_active,
      createdBy: row.created_by,
      createdAt: row.created_at,
      formadores: [],
    };
  }

  async updateCampaign(
    accessToken: string,
    id: string,
    input: UpdateCampaignInput,
  ): Promise<CampaignRecord> {
    const client = createUserDataClient(this.config, accessToken);
    const patch: Record<string, unknown> = {};
    if (input.name !== undefined) patch['name'] = input.name;
    if (input.description !== undefined) patch['description'] = input.description;
    if (input.isActive !== undefined) patch['is_active'] = input.isActive;

    const { data, error } = await client
      .from('campaigns')
      .update(patch)
      .eq('id', id)
      .select('id,name,description,is_active,created_by,created_at')
      .single();

    if (error || !data) throw mapCampaignError(error ?? {});
    const row = campaignRowSchema.parse(data);
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      isActive: row.is_active,
      createdBy: row.created_by,
      createdAt: row.created_at,
      formadores: [],
    };
  }

  async deleteCampaign(accessToken: string, id: string): Promise<void> {
    const client = createUserDataClient(this.config, accessToken);
    const { error } = await client.from('campaigns').delete().eq('id', id);
    if (error) throw mapCampaignError(error);
  }

  async assignFormador(
    accessToken: string,
    campaignId: string,
    formadorId: string,
    assignedBy: string,
  ): Promise<void> {
    const client = createUserDataClient(this.config, accessToken);
    const { error } = await client.from('campaign_formadores').upsert(
      {
        campaign_id: campaignId,
        formador_id: formadorId,
        assigned_by: assignedBy,
      },
      { onConflict: 'campaign_id,formador_id' },
    );
    if (error) throw mapCampaignError(error);
  }

  async removeFormador(
    accessToken: string,
    campaignId: string,
    formadorId: string,
  ): Promise<void> {
    const client = createUserDataClient(this.config, accessToken);
    const { error } = await client
      .from('campaign_formadores')
      .delete()
      .eq('campaign_id', campaignId)
      .eq('formador_id', formadorId);
    if (error) throw mapCampaignError(error);
  }

  async listDirectoryUsers(
    accessToken: string,
    role: 'formador' | 'asesor',
  ): Promise<DirectoryUserRecord[]> {
    const client = createUserDataClient(this.config, accessToken);
    const response = await client.rpc('cohort_directory_users', {
      target_role: role,
    });
    if (response.error) throw mapCampaignError(response.error);
    const rows = directoryRowSchema.parse(response.data ?? []);
    return rows.map((row) => ({
      id: row.user_id,
      firstName: row.first_name,
      lastName: row.last_name,
      avatarUrl: row.avatar_url,
    }));
  }
}
