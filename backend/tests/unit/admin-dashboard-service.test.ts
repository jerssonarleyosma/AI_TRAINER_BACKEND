import { describe, expect, it, vi } from 'vitest';
import { AdminDashboardService } from '../../src/services/admin-dashboard.service.js';
import type { TrainingDocument } from '../../src/schemas/training.schema.js';

const document: TrainingDocument = {
  id: '00000000-0000-4000-8000-000000000003',
  title: 'Material',
  description: null,
  campaign: 'Onboarding',
  fileName: 'material.pdf',
  mimeType: 'application/pdf',
  fileSize: 1024,
  status: 'uploaded',
  audience: 'training',
  errorMessage: null,
  createdBy: '00000000-0000-4000-8000-000000000002',
  createdAt: '2026-12-09T10:00:00Z',
  updatedAt: '2026-12-09T10:00:00Z',
};

describe('Resumen administrativo', () => {
  it('combina cuentas, todos los documentos y conexiones de hoy', async () => {
    const userCounter = { countUsers: vi.fn().mockResolvedValue(35) };
    const documents = {
      listDocuments: vi.fn().mockResolvedValue([document, document, document]),
    };
    const sessions = {
      countLoginSessions: vi.fn().mockResolvedValue(6),
    };
    const service = new AdminDashboardService(userCounter, documents, sessions);

    const start = new Date('2026-12-09T05:00:00Z');
    const end = new Date('2026-12-10T05:00:00Z');
    await expect(
      service.getSummary('verified-user-token', start, end),
    ).resolves.toEqual({
      userCount: 35,
      documentCount: 3,
      sessionsToday: 6,
    });
    expect(userCounter.countUsers).toHaveBeenCalledWith('verified-user-token');
    expect(documents.listDocuments).toHaveBeenCalledWith('verified-user-token');
    expect(sessions.countLoginSessions).toHaveBeenCalledWith(start, end);
  });
});
