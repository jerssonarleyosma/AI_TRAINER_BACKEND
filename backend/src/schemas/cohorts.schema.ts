import { z } from 'zod';

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;
const timeRegex = /^\d{2}:\d{2}(:\d{2})?$/;

export const uuidParamSchema = z.object({
  id: z.uuid(),
});

export const campaignFormadorParamsSchema = z.object({
  id: z.uuid(),
  formadorId: z.uuid(),
});

export const cohortDayParamsSchema = z.object({
  id: z.uuid(),
  dayId: z.uuid(),
});

export const cohortDayItemParamsSchema = z.object({
  id: z.uuid(),
  dayId: z.uuid(),
  itemId: z.uuid(),
});

export const createCampaignSchema = z
  .object({
    name: z.string().trim().min(1).max(150),
    description: z.string().trim().max(1000).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

export const updateCampaignSchema = z
  .object({
    name: z.string().trim().min(1).max(150).optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

export const assignFormadorSchema = z
  .object({
    formadorId: z.uuid(),
  })
  .strict();

export const createCohortSchema = z
  .object({
    campaignId: z.uuid(),
    formadorId: z.uuid().nullable().optional(),
    name: z.string().trim().min(1).max(180),
    startDate: z.string().regex(isoDateRegex, 'Fecha de inicio inválida (YYYY-MM-DD)'),
    endDate: z.string().regex(isoDateRegex, 'Fecha de fin inválida (YYYY-MM-DD)'),
    defaultStartTime: z.string().regex(timeRegex).default('08:00'),
    defaultEndTime: z.string().regex(timeRegex).default('17:00'),
    includeWeekends: z.boolean().default(false),
    status: z.enum(['draft', 'active', 'completed']).default('active'),
  })
  .strict()
  .refine((data) => data.endDate >= data.startDate, {
    message: 'La fecha de fin debe ser igual o posterior a la de inicio',
    path: ['endDate'],
  });

export const updateCohortSchema = z
  .object({
    name: z.string().trim().min(1).max(180).optional(),
    status: z.enum(['draft', 'active', 'completed']).optional(),
    formadorId: z.uuid().nullable().optional(),
  })
  .strict();

export const updateScheduleDaySchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    startTime: z.string().regex(timeRegex).optional(),
    endTime: z.string().regex(timeRegex).optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
    isAiEnabled: z.boolean().optional(),
    isFutureUnlocked: z.boolean().optional(),
  })
  .strict();

export const addDayItemSchema = z
  .object({
    documentId: z.uuid(),
    itemOrder: z.number().int().min(1).max(50).optional(),
    isRequired: z.boolean().default(true),
  })
  .strict();

export const enrollAdvisorSchema = z
  .object({
    asesorId: z.uuid(),
    entryDate: z.string().regex(isoDateRegex).optional(),
  })
  .strict();

export const bulkEnrollAdvisorsSchema = z
  .object({
    asesorIds: z.array(z.uuid()).min(1).max(200),
    entryDate: z.string().regex(isoDateRegex).optional(),
  })
  .strict();

export const createAdvisorSchema = z
  .object({
    firstName: z.string().trim().min(1).max(80),
    lastName: z.string().trim().min(1).max(80),
    email: z.email().max(254),
    password: z.string().min(8).max(128),
  })
  .strict();

export type CreateCampaignInput = z.infer<typeof createCampaignSchema>;
export type UpdateCampaignInput = z.infer<typeof updateCampaignSchema>;
export type CreateCohortInput = z.infer<typeof createCohortSchema>;
export type UpdateCohortInput = z.infer<typeof updateCohortSchema>;
export type UpdateScheduleDayInput = z.infer<typeof updateScheduleDaySchema>;
export type AddDayItemInput = z.infer<typeof addDayItemSchema>;
export type EnrollAdvisorInput = z.infer<typeof enrollAdvisorSchema>;
export type BulkEnrollAdvisorsInput = z.infer<typeof bulkEnrollAdvisorsSchema>;
export type CreateAdvisorInput = z.infer<typeof createAdvisorSchema>;
