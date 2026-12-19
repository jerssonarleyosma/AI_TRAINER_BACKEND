import type { Request, Response } from 'express';
import { createAdminSupabaseClient, createUserDataClient } from '../config/supabase.js';
import { AppError } from '../errors/app-error.js';
import type { CohortsRepository } from '../repositories/cohorts.repository.js';
import type { Environment } from '../schemas/env.schema.js';
import type { UserRoleReader } from '../types/roles.js';
import type { AuthContext } from '../types/session.js';
import {
  addDayItemSchema,
  bulkEnrollAdvisorsSchema,
  cohortDayItemParamsSchema,
  cohortDayParamsSchema,
  createAdvisorSchema,
  createCohortSchema,
  enrollAdvisorSchema,
  updateCohortSchema,
  updateScheduleDaySchema,
  uuidParamSchema,
} from '../schemas/cohorts.schema.js';
import {
  computeAdvisorCalendar,
  summarizeAdvisorProgress,
} from '../services/cohort-calendar.service.js';

export class CohortsController {
  constructor(
    private readonly cohorts: CohortsRepository,
    private readonly userRoles: UserRoleReader,
    private readonly config: Environment,
  ) { }

  list = async (_request: Request, response: Response): Promise<void> => {
    const auth = response.locals['auth'] as AuthContext;
    const data = await this.cohorts.listCohorts(auth.accessToken);
    response.status(200).json({ ok: true, data: { cohorts: data } });
  };

  create = async (request: Request, response: Response): Promise<void> => {
    const auth = response.locals['auth'] as AuthContext;
    const body = createCohortSchema.parse(request.body);
    const cohort = await this.cohorts.createCohortWithDays(
      auth.accessToken,
      auth.user.id,
      body,
    );
    response.status(201).json({ ok: true, data: { cohort } });
  };

  update = async (request: Request, response: Response): Promise<void> => {
    const auth = response.locals['auth'] as AuthContext;
    const { id } = uuidParamSchema.parse(request.params);
    const body = updateCohortSchema.parse(request.body);
    const cohort = await this.cohorts.updateCohort(auth.accessToken, id, body);
    response.status(200).json({ ok: true, data: { cohort } });
  };

  updateDay = async (request: Request, response: Response): Promise<void> => {
    const auth = response.locals['auth'] as AuthContext;
    const { id, dayId } = cohortDayParamsSchema.parse(request.params);
    const body = updateScheduleDaySchema.parse(request.body);
    await this.cohorts.updateScheduleDay(auth.accessToken, id, dayId, body);
    response.status(200).json({ ok: true, data: { updated: true } });
  };

  addDayItem = async (request: Request, response: Response): Promise<void> => {
    const auth = response.locals['auth'] as AuthContext;
    const { dayId } = cohortDayParamsSchema.parse(request.params);
    const body = addDayItemSchema.parse(request.body);
    await this.cohorts.addDayItem(auth.accessToken, dayId, body);
    response.status(201).json({ ok: true, data: { added: true } });
  };

  removeDayItem = async (request: Request, response: Response): Promise<void> => {
    const auth = response.locals['auth'] as AuthContext;
    const { dayId, itemId } = cohortDayItemParamsSchema.parse(request.params);
    await this.cohorts.removeDayItem(auth.accessToken, dayId, itemId);
    response.status(200).json({ ok: true, data: { removed: true } });
  };

  enrollAdvisor = async (request: Request, response: Response): Promise<void> => {
    const auth = response.locals['auth'] as AuthContext;
    const { id } = uuidParamSchema.parse(request.params);
    const body = enrollAdvisorSchema.parse(request.body);
    const cohort = await this.cohorts.getCohortById(auth.accessToken, id);
    await this.cohorts.enrollAdvisor(auth.accessToken, cohort, body);
    response.status(201).json({ success: true, data: { enrolled: true }, message: 'Asesor inscrito' });
  };

  bulkEnrollAdvisors = async (request: Request, response: Response): Promise<void> => {
    const auth = response.locals['auth'] as AuthContext;
    const { id } = uuidParamSchema.parse(request.params);
    const body = bulkEnrollAdvisorsSchema.parse(request.body);
    const cohort = await this.cohorts.getCohortById(auth.accessToken, id);
    for (const asesorId of body.asesorIds) {
      await this.cohorts.enrollAdvisor(auth.accessToken, cohort, {
        asesorId,
        ...(body.entryDate ? { entryDate: body.entryDate } : {}),
      });
    }
    response.status(201).json({
      success: true,
      data: { enrolledCount: body.asesorIds.length },
      message: `${body.asesorIds.length} asesor(es) inscritos`,
    });
  };

  createAdvisor = async (request: Request, response: Response): Promise<void> => {
    const auth = response.locals['auth'] as AuthContext;
    const body = createAdvisorSchema.parse(request.body);
    if (!this.config.SUPABASE_SERVICE_ROLE_KEY?.trim()) {
      throw new AppError(
        503,
        'ADMIN_CREATE_UNAVAILABLE',
        'Falta configurar SUPABASE_SERVICE_ROLE_KEY en el backend.',
      );
    }

    const adminClient = createAdminSupabaseClient(this.config);
    let targetUserId: string;
    const { data, error } = await adminClient.auth.admin.createUser({
      email: body.email,
      password: body.password,
      email_confirm: true,
      user_metadata: {
        given_name: body.firstName,
        family_name: body.lastName,
      },
    });
    if (error || !data.user) {
      const msg = error?.message ?? 'No se pudo crear el asesor.';
      if (msg.toLowerCase().includes('already')) {
        const listed = await adminClient.auth.admin.listUsers({ page: 1, perPage: 1000 });
        const existing = listed.data.users.find(
          (u) => u.email?.toLowerCase() === body.email.toLowerCase(),
        );
        if (existing) {
          targetUserId = existing.id;
        } else {
          throw new AppError(409, 'ADVISOR_CREATE_FAILED', 'Ese correo ya está registrado.');
        }
      } else {
        throw new AppError(400, 'ADVISOR_CREATE_FAILED', msg);
      }
    } else {
      targetUserId = data.user.id;
    }

    const userClient = createUserDataClient(this.config, auth.accessToken);
    const roleRes = await userClient.rpc('cohort_assign_asesor_role', {
      target_user_id: targetUserId,
    });
    if (roleRes.error) {
      const { data: roleRow, error: roleLookupErr } = await adminClient
        .from('roles')
        .select('id')
        .eq('name', 'asesor')
        .single();
      if (roleLookupErr || !roleRow) {
        throw new AppError(400, 'ADVISOR_ROLE_FAILED', roleRes.error.message);
      }
      await adminClient.from('user_roles').upsert(
        { user_id: targetUserId, role_id: Number(roleRow.id) },
        { onConflict: 'user_id,role_id' },
      );
    }

    response.status(201).json({
      success: true,
      data: {
        user: {
          id: targetUserId,
          firstName: body.firstName,
          lastName: body.lastName,
          avatarUrl: null,
        },
      },
      message: 'Asesor creado correctamente',
    });
  };

  calendar = async (request: Request, response: Response): Promise<void> => {
    const auth = response.locals['auth'] as AuthContext;
    const { id } = uuidParamSchema.parse(request.params);
    const roles = await this.userRoles.getForUser(auth.user.id, auth.accessToken);
    const isManager = roles.some((r) => r === 'admin' || r === 'gerente' || r === 'formador');

    const [cohort, days, examStatuses] = await Promise.all([
      this.cohorts.getCohortById(auth.accessToken, id),
      this.cohorts.listScheduleDays(auth.accessToken, id),
      this.cohorts.getExamStatuses(
        auth.accessToken,
        id,
        isManager ? undefined : auth.user.id,
      ),
    ]);

    if (!isManager) {
      const computed = computeAdvisorCalendar(days, examStatuses, auth.user.id);
      const summary = summarizeAdvisorProgress(
        auth.user.id,
        'Mi progreso',
        cohort.startDate,
        computed,
      );
      response.status(200).json({
        ok: true,
        data: {
          cohort,
          days: computed,
          summary,
        },
      });
      return;
    }

    const enrollments = await this.cohorts.listEnrollments(auth.accessToken, id);
    const advisorSummaries = enrollments.map((enrollment) => {
      const computed = computeAdvisorCalendar(days, examStatuses, enrollment.asesorId);
      return summarizeAdvisorProgress(
        enrollment.asesorId,
        enrollment.asesorName,
        enrollment.entryDate,
        computed,
      );
    });

    const managerDays = computeAdvisorCalendar(days, [], auth.user.id).map((day) => ({
      ...day,
      isUnlocked: true,
      blockingDayNumber: null,
      visualStatus: day.isAiEnabled ? 'ai_autonomous' : 'live_formador',
    }));

    response.status(200).json({
      ok: true,
      data: {
        cohort,
        days: managerDays,
        summary: null,
        advisorSummaries,
      },
    });
  };

  progress = async (request: Request, response: Response): Promise<void> => {
    const auth = response.locals['auth'] as AuthContext;
    const { id } = uuidParamSchema.parse(request.params);
    const [cohort, days, enrollments, examStatuses] = await Promise.all([
      this.cohorts.getCohortById(auth.accessToken, id),
      this.cohorts.listScheduleDays(auth.accessToken, id),
      this.cohorts.listEnrollments(auth.accessToken, id),
      this.cohorts.getExamStatuses(auth.accessToken, id),
    ]);

    const advisors = enrollments.map((enrollment) => {
      const computed = computeAdvisorCalendar(days, examStatuses, enrollment.asesorId);
      return summarizeAdvisorProgress(
        enrollment.asesorId,
        enrollment.asesorName,
        enrollment.entryDate,
        computed,
      );
    });

    response.status(200).json({
      ok: true,
      data: {
        cohort,
        advisors,
      },
    });
  };
}
