import { z } from 'zod';
import { createUserDataClient } from '../config/supabase.js';
import { AppError } from '../errors/app-error.js';
import type { Environment } from '../schemas/env.schema.js';
import type {
  AddDayItemInput,
  CreateCohortInput,
  EnrollAdvisorInput,
  UpdateCohortInput,
  UpdateScheduleDayInput,
} from '../schemas/cohorts.schema.js';
import {
  generateCohortDaySlots,
  getBogotaToday,
  type AdvisorExamStatus,
  type DayItemRecord,
  type ScheduleDayRecord,
} from '../services/cohort-calendar.service.js';

export interface CohortRecord {
  id: string;
  campaignId: string;
  campaignName: string;
  formadorId: string | null;
  name: string;
  startDate: string;
  endDate: string;
  defaultStartTime: string;
  defaultEndTime: string;
  status: 'draft' | 'active' | 'completed';
  createdAt: string;
}

export interface CohortEnrollmentRecord {
  id: string;
  cohortId: string;
  asesorId: string;
  asesorName: string;
  entryDate: string;
  status: 'active' | 'catching_up' | 'up_to_date' | 'completed';
  enrolledAt: string;
}

export interface CohortAccessCheck {
  allowed: boolean;
  reasonCode: string;
  blockingDayNumber: number | null;
  blockingDayTitle: string | null;
  cohortId: string | null;
  cohortName: string | null;
}

const cohortRowSchema = z.object({
  id: z.uuid(),
  campaign_id: z.uuid(),
  formador_id: z.uuid().nullable(),
  name: z.string(),
  start_date: z.string(),
  end_date: z.string(),
  default_start_time: z.string(),
  default_end_time: z.string(),
  status: z.enum(['draft', 'active', 'completed']),
  created_at: z.string(),
  campaigns: z.object({ name: z.string() }).nullable().optional(),
});

const dayRowSchema = z.object({
  id: z.uuid(),
  cohort_id: z.uuid(),
  day_number: z.number().int(),
  scheduled_date: z.string(),
  start_time: z.string(),
  end_time: z.string(),
  title: z.string(),
  notes: z.string().nullable(),
  is_ai_enabled: z.boolean(),
  is_future_unlocked: z.boolean(),
  cohort_day_items: z
    .array(
      z.object({
        id: z.uuid(),
        schedule_day_id: z.uuid(),
        document_id: z.uuid(),
        item_order: z.number().int(),
        is_required: z.boolean(),
        training_documents: z.object({ title: z.string() }).nullable().optional(),
      }),
    )
    .optional(),
});

const examStatusRowSchema = z.array(
  z.object({
    advisor_id: z.uuid(),
    document_id: z.uuid(),
    passed: z.boolean(),
    latest_status: z.string().nullable(),
    best_grade: z.number().nullable(),
    passing_grade: z.number().nullable(),
  }),
);

const accessCheckRowSchema = z.object({
  allowed: z.boolean(),
  reason_code: z.string(),
  blocking_day_number: z.number().int().nullable(),
  blocking_day_title: z.string().nullable(),
  cohort_id: z.uuid().nullable(),
  cohort_name: z.string().nullable(),
});

function mapCohortError(error: { code?: string; message?: string }) {
  if (error.code === '23505') {
    return new AppError(409, 'COHORT_DUPLICATE', 'El registro ya existe en esta cohorte.');
  }
  if (error.code === '42501') {
    return new AppError(403, 'FORBIDDEN', 'No tienes permiso para operar esta cohorte.');
  }
  return new AppError(503, 'COHORT_DB_ERROR', error.message || 'Error consultando cohortes.');
}

export class CohortsRepository {
  constructor(private readonly config: Environment) {}

  async listCohorts(accessToken: string): Promise<CohortRecord[]> {
    const client = createUserDataClient(this.config, accessToken);
    const { data, error } = await client
      .from('training_cohorts')
      .select('id,campaign_id,formador_id,name,start_date,end_date,default_start_time,default_end_time,status,created_at,campaigns(name)')
      .order('start_date', { ascending: false });
    if (error) throw mapCohortError(error);
    const rows = z.array(cohortRowSchema).parse(data ?? []);
    return rows.map((r) => ({
      id: r.id,
      campaignId: r.campaign_id,
      campaignName: r.campaigns?.name ?? 'Campaña',
      formadorId: r.formador_id,
      name: r.name,
      startDate: r.start_date,
      endDate: r.end_date,
      defaultStartTime: r.default_start_time,
      defaultEndTime: r.default_end_time,
      status: r.status,
      createdAt: r.created_at,
    }));
  }

  async getCohortById(accessToken: string, cohortId: string): Promise<CohortRecord> {
    const client = createUserDataClient(this.config, accessToken);
    const { data, error } = await client
      .from('training_cohorts')
      .select('id,campaign_id,formador_id,name,start_date,end_date,default_start_time,default_end_time,status,created_at,campaigns(name)')
      .eq('id', cohortId)
      .single();
    if (error || !data) throw mapCohortError(error ?? {});
    const r = cohortRowSchema.parse(data);
    return {
      id: r.id,
      campaignId: r.campaign_id,
      campaignName: r.campaigns?.name ?? 'Campaña',
      formadorId: r.formador_id,
      name: r.name,
      startDate: r.start_date,
      endDate: r.end_date,
      defaultStartTime: r.default_start_time,
      defaultEndTime: r.default_end_time,
      status: r.status,
      createdAt: r.created_at,
    };
  }

  async createCohortWithDays(
    accessToken: string,
    userId: string,
    input: CreateCohortInput,
  ): Promise<CohortRecord> {
    const slots = generateCohortDaySlots(
      input.startDate,
      input.endDate,
      input.includeWeekends,
    );
    const client = createUserDataClient(this.config, accessToken);
    const { data, error } = await client
      .from('training_cohorts')
      .insert({
        campaign_id: input.campaignId,
        formador_id: input.formadorId ?? userId,
        name: input.name,
        start_date: input.startDate,
        end_date: input.endDate,
        default_start_time: input.defaultStartTime,
        default_end_time: input.defaultEndTime,
        status: input.status,
      })
      .select('id,campaign_id,formador_id,name,start_date,end_date,default_start_time,default_end_time,status,created_at,campaigns(name)')
      .single();
    if (error || !data) throw mapCohortError(error ?? {});
    const cohort = cohortRowSchema.parse(data);

    const dayRows = slots.map((slot) => ({
      cohort_id: cohort.id,
      day_number: slot.dayNumber,
      scheduled_date: slot.scheduledDate,
      start_time: input.defaultStartTime,
      end_time: input.defaultEndTime,
      title: slot.title,
    }));
    const { error: daysError } = await client
      .from('cohort_schedule_days')
      .insert(dayRows);
    if (daysError) throw mapCohortError(daysError);

    return {
      id: cohort.id,
      campaignId: cohort.campaign_id,
      campaignName: cohort.campaigns?.name ?? 'Campaña',
      formadorId: cohort.formador_id,
      name: cohort.name,
      startDate: cohort.start_date,
      endDate: cohort.end_date,
      defaultStartTime: cohort.default_start_time,
      defaultEndTime: cohort.default_end_time,
      status: cohort.status,
      createdAt: cohort.created_at,
    };
  }

  async updateCohort(
    accessToken: string,
    cohortId: string,
    input: UpdateCohortInput,
  ): Promise<CohortRecord> {
    const client = createUserDataClient(this.config, accessToken);
    const patch: Record<string, unknown> = {};
    if (input.name !== undefined) patch['name'] = input.name;
    if (input.status !== undefined) patch['status'] = input.status;
    if (input.formadorId !== undefined) patch['formador_id'] = input.formadorId;
    const { error } = await client.from('training_cohorts').update(patch).eq('id', cohortId);
    if (error) throw mapCohortError(error);
    return this.getCohortById(accessToken, cohortId);
  }

  async listScheduleDays(accessToken: string, cohortId: string): Promise<ScheduleDayRecord[]> {
    const client = createUserDataClient(this.config, accessToken);
    const { data, error } = await client
      .from('cohort_schedule_days')
      .select(
        'id,cohort_id,day_number,scheduled_date,start_time,end_time,title,notes,is_ai_enabled,is_future_unlocked,cohort_day_items(id,schedule_day_id,document_id,item_order,is_required,training_documents(title))',
      )
      .eq('cohort_id', cohortId)
      .order('day_number', { ascending: true });
    if (error) throw mapCohortError(error);
    const rows = z.array(dayRowSchema).parse(data ?? []);
    return rows.map((row) => ({
      id: row.id,
      cohortId: row.cohort_id,
      dayNumber: row.day_number,
      scheduledDate: row.scheduled_date,
      startTime: row.start_time,
      endTime: row.end_time,
      title: row.title,
      notes: row.notes,
      isAiEnabled: row.is_ai_enabled,
      isFutureUnlocked: row.is_future_unlocked,
      items: (row.cohort_day_items ?? []).map(
        (item): DayItemRecord => ({
          id: item.id,
          scheduleDayId: item.schedule_day_id,
          documentId: item.document_id,
          documentTitle: item.training_documents?.title ?? 'Curso',
          itemOrder: item.item_order,
          isRequired: item.is_required,
        }),
      ),
    }));
  }

  async updateScheduleDay(
    accessToken: string,
    cohortId: string,
    dayId: string,
    input: UpdateScheduleDayInput,
  ): Promise<void> {
    const client = createUserDataClient(this.config, accessToken);
    const patch: Record<string, unknown> = {};
    if (input.title !== undefined) patch['title'] = input.title;
    if (input.startTime !== undefined) patch['start_time'] = input.startTime;
    if (input.endTime !== undefined) patch['end_time'] = input.endTime;
    if (input.notes !== undefined) patch['notes'] = input.notes;
    if (input.isAiEnabled !== undefined) patch['is_ai_enabled'] = input.isAiEnabled;
    if (input.isFutureUnlocked !== undefined) patch['is_future_unlocked'] = input.isFutureUnlocked;

    const { error } = await client
      .from('cohort_schedule_days')
      .update(patch)
      .eq('id', dayId)
      .eq('cohort_id', cohortId);
    if (error) throw mapCohortError(error);
  }

  async addDayItem(
    accessToken: string,
    dayId: string,
    input: AddDayItemInput,
  ): Promise<void> {
    const client = createUserDataClient(this.config, accessToken);
    const { error } = await client.from('cohort_day_items').insert({
      schedule_day_id: dayId,
      document_id: input.documentId,
      item_order: input.itemOrder ?? 1,
      is_required: input.isRequired,
    });
    if (error) throw mapCohortError(error);
  }

  async removeDayItem(accessToken: string, dayId: string, itemId: string): Promise<void> {
    const client = createUserDataClient(this.config, accessToken);
    const { error } = await client
      .from('cohort_day_items')
      .delete()
      .eq('id', itemId)
      .eq('schedule_day_id', dayId);
    if (error) throw mapCohortError(error);
  }

  async enrollAdvisor(
    accessToken: string,
    cohort: CohortRecord,
    input: EnrollAdvisorInput,
  ): Promise<void> {
    const entryDate = input.entryDate ?? getBogotaToday();
    const status = entryDate > cohort.startDate ? 'catching_up' : 'active';
    const client = createUserDataClient(this.config, accessToken);
    const { error } = await client.from('cohort_enrollments').upsert(
      {
        cohort_id: cohort.id,
        asesor_id: input.asesorId,
        entry_date: entryDate,
        status,
      },
      { onConflict: 'cohort_id,asesor_id' },
    );
    if (error) throw mapCohortError(error);
  }

  async listEnrollments(
    accessToken: string,
    cohortId: string,
  ): Promise<CohortEnrollmentRecord[]> {
    const client = createUserDataClient(this.config, accessToken);
    const { data, error } = await client
      .from('cohort_enrollments')
      .select('id,cohort_id,asesor_id,entry_date,status,enrolled_at,profiles:asesor_id(first_name,last_name)')
      .eq('cohort_id', cohortId)
      .order('enrolled_at', { ascending: true });
    if (error) throw mapCohortError(error);

    return (data ?? []).map((row) => {
      const profile = (row as { profiles?: { first_name?: string | null; last_name?: string | null } | null }).profiles;
      const fullName = [profile?.first_name, profile?.last_name].filter(Boolean).join(' ').trim();
      return {
        id: String(row.id),
        cohortId: String(row.cohort_id),
        asesorId: String(row.asesor_id),
        asesorName: fullName || String(row.asesor_id).slice(0, 8),
        entryDate: String(row.entry_date),
        status: row.status as CohortEnrollmentRecord['status'],
        enrolledAt: String(row.enrolled_at),
      };
    });
  }

  async getExamStatuses(
    accessToken: string,
    cohortId: string,
    advisorId?: string,
  ): Promise<AdvisorExamStatus[]> {
    const client = createUserDataClient(this.config, accessToken);
    const response = await client.rpc('cohort_advisor_exam_statuses', {
      target_cohort_id: cohortId,
      target_advisor_id: advisorId ?? null,
    });
    if (response.error) throw mapCohortError(response.error);
    const rows = examStatusRowSchema.parse(response.data ?? []);
    return rows.map((row) => ({
      advisorId: row.advisor_id,
      documentId: row.document_id,
      passed: row.passed,
      latestStatus: row.latest_status,
      bestGrade: row.best_grade,
      passingGrade: row.passing_grade ?? 7,
    }));
  }

  async checkDocumentAccess(
    accessToken: string,
    documentId: string,
  ): Promise<CohortAccessCheck> {
    const client = createUserDataClient(this.config, accessToken);
    const response = await client.rpc('cohort_check_document_access', {
      target_document_id: documentId,
    });
    if (response.error) throw mapCohortError(response.error);
    const rawList = z.array(accessCheckRowSchema).safeParse(response.data);
    const row = rawList.success
      ? rawList.data[0]
      : accessCheckRowSchema.safeParse(response.data).data;
    if (!row) {
      return {
        allowed: true,
        reasonCode: 'NO_COHORT_RESTRICTION',
        blockingDayNumber: null,
        blockingDayTitle: null,
        cohortId: null,
        cohortName: null,
      };
    }
    return {
      allowed: row.allowed,
      reasonCode: row.reason_code,
      blockingDayNumber: row.blocking_day_number,
      blockingDayTitle: row.blocking_day_title,
      cohortId: row.cohort_id,
      cohortName: row.cohort_name,
    };
  }
}
