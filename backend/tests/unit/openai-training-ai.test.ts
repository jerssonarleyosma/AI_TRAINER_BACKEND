import { describe, expect, it, vi } from 'vitest';
import { parseEnvironment } from '../../src/config/env.js';
import { OpenAiTrainingAiService } from '../../src/services/openai-training-ai.service.js';
import { testSupabaseEnvironment } from '../fixtures/env.js';

const config = parseEnvironment({
  ...testSupabaseEnvironment,
  AI_PROVIDER: 'openai',
  AI_API_KEY: 'test-only-api-key',
  AI_MODEL: 'gpt-4o-mini',
});

describe('OpenAI training provider failures', () => {
  it.each([
    [401, 'AI_ACCESS_DENIED'],
    [403, 'AI_ACCESS_DENIED'],
    [429, 'AI_QUOTA_OR_RATE_LIMIT'],
    [400, 'AI_REQUEST_REJECTED'],
    [404, 'AI_MODEL_UNAVAILABLE'],
  ])(
    'classifies upstream HTTP %i without exposing its response body',
    async (status, code) => {
      const fetchImplementation = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response('sensitive upstream detail', { status }),
        );
      const service = new OpenAiTrainingAiService(config, fetchImplementation);

      await expect(
        service.embed(['contenido de prueba']),
      ).rejects.toMatchObject({
        statusCode: 502,
        code,
      });
      expect(fetchImplementation).toHaveBeenCalledOnce();
    },
  );
});
