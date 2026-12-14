import { describe, expect, it, vi } from 'vitest';
import { parseEnvironment } from '../../src/config/env.js';
import { SupabaseTrainingRepository } from '../../src/repositories/training.repository.js';
import { testSupabaseEnvironment } from '../fixtures/env.js';

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Repositorio de asignaciones formativas', () => {
  it('el currículo bloqueado por examen conserva el 409 sin revelar soluciones', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(
        response({ code: 'P0001', message: 'EXAM_IN_PROGRESS' }, 400),
      );
    const repository = new SupabaseTrainingRepository(
      parseEnvironment(testSupabaseEnvironment),
      fetch,
    );
    await expect(
      repository.getCurriculum(
        'a1fdb41a-3bd7-4a2d-b27b-21bd6d678a01',
        'verified-user-token',
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: 'EXAM_IN_PROGRESS' });
  });
  it('mapea directorio de asesores y métricas usando el JWT de sesión', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        response([
          {
            advisor_id: 'c60d73a8-f61e-4eab-90e8-7452a7f3670e',
            first_name: 'Ana',
            last_name: 'Asesora',
            document_id: 'a1fdb41a-3bd7-4a2d-b27b-21bd6d678a01',
            document_title: 'Manual de atención',
          },
          {
            advisor_id: 'c60d73a8-f61e-4eab-90e8-7452a7f3670e',
            first_name: 'Ana',
            last_name: 'Asesora',
            document_id: null,
            document_title: null,
          },
        ]),
      )
      .mockResolvedValueOnce(
        response([{ material_count: 2, advisor_count: 5, quiz_count: 9 }]),
      );
    const repository = new SupabaseTrainingRepository(
      parseEnvironment(testSupabaseEnvironment),
      fetch,
    );

    await expect(
      repository.getAssignmentDirectory('verified-user-token'),
    ).resolves.toEqual([
      {
        advisorId: 'c60d73a8-f61e-4eab-90e8-7452a7f3670e',
        firstName: 'Ana',
        lastName: 'Asesora',
        documentId: 'a1fdb41a-3bd7-4a2d-b27b-21bd6d678a01',
        documentTitle: 'Manual de atención',
      },
      {
        advisorId: 'c60d73a8-f61e-4eab-90e8-7452a7f3670e',
        firstName: 'Ana',
        lastName: 'Asesora',
        documentId: null,
        documentTitle: null,
      },
    ]);
    await expect(
      repository.getFormadorDashboardSummary('verified-user-token'),
    ).resolves.toEqual({
      materialCount: 2,
      advisorCount: 5,
      quizCount: 9,
    });

    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [url, options] of fetch.mock.calls) {
      expect(url).toEqual(
        expect.stringContaining('/rest/v1/rpc/training_formador_'),
      );
      expect(new Headers(options?.headers).get('Authorization')).toBe(
        'Bearer verified-user-token',
      );
    }
  });

  it('obtiene materiales asignados y quizzes pendientes del asesor', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(
        response([{ material_count: 3, pending_quiz_count: 7 }]),
      );
    const repository = new SupabaseTrainingRepository(
      parseEnvironment(testSupabaseEnvironment),
      fetch,
    );

    await expect(
      repository.getAsesorDashboardSummary('advisor-user-token'),
    ).resolves.toEqual({ materialCount: 3, pendingQuizCount: 7 });

    const [url, options] = fetch.mock.calls[0] ?? [];
    expect(url).toEqual(
      expect.stringContaining('/rest/v1/rpc/training_asesor_dashboard_summary'),
    );
    expect(new Headers(options?.headers).get('Authorization')).toBe(
      'Bearer advisor-user-token',
    );
  });

  it('no expone errores de política al intentar asignar material ajeno', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(
        response(
          { code: '42501', message: 'detalle interno de la base de datos' },
          403,
        ),
      );
    const repository = new SupabaseTrainingRepository(
      parseEnvironment(testSupabaseEnvironment),
      fetch,
    );

    await expect(
      repository.grantDocumentAccess(
        'c60d73a8-f61e-4eab-90e8-7452a7f3670e',
        'a1fdb41a-3bd7-4a2d-b27b-21bd6d678a01',
        '9c939d42-5925-4db8-ae5d-884429139f4a',
        'verified-user-token',
      ),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });
  });
});
