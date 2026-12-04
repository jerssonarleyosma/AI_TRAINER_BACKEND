import { describe, expect, it } from 'vitest';
import { databaseDiagnosticCode } from '../../src/utils/database-diagnostic.js';

describe('diagnóstico seguro de PostgreSQL', () => {
  it.each(['28P01', '42501', 'SELF_SIGNED_CERT_IN_CHAIN', 'ENOTFOUND'])(
    'permite el código conocido %s sin incluir el mensaje',
    (code) => {
      expect(
        databaseDiagnosticCode({
          code,
          message: 'postgresql://usuario:secreto@host',
          detail: 'SQL con datos privados',
        }),
      ).toBe(code);
    },
  );

  it.each([null, undefined, 'secreto', { code: 'postgresql://secreto' }])(
    'no propaga entradas desconocidas',
    (error) => {
      expect(databaseDiagnosticCode(error)).toBe('UNCLASSIFIED');
    },
  );

  it('clasifica el timeout sin código que emite pg', () => {
    expect(
      databaseDiagnosticCode(
        new Error('Connection terminated due to connection timeout'),
      ),
    ).toBe('CONNECTION_TIMEOUT');
  });
});
