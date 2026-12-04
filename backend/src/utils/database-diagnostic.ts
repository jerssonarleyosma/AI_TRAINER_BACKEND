const databaseCodes = [
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ECONNRESET',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_OSSL_PEM_NO_START_LINE',
  '28P01',
  '28000',
  '3D000',
  '42501',
  '42P01',
  '42883',
  '42703',
  '53300',
  '57014',
] as const;

export type DatabaseDiagnosticCode =
  | (typeof databaseCodes)[number]
  | 'CONNECTION_TIMEOUT'
  | 'CHECK_FAILED'
  | 'UNCLASSIFIED';

export type SessionVerificationCheck =
  | 'transaccion'
  | 'cuenta_tecnica'
  | 'tabla_permisos_rls'
  | 'funcion_privada'
  | 'columnas'
  | 'ejecucion_funcion'
  | 'limite_login'
  | 'fin_transaccion';

export type AuthReadinessStage =
  SessionVerificationCheck | 'configuracion_sesiones' | 'conexion_tls';

// Nunca devuelve mensajes, URLs, detalles SQL ni códigos desconocidos.
export function databaseDiagnosticCode(error: unknown): DatabaseDiagnosticCode {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = databaseCodes.find((allowed) => allowed === error.code);
    if (code) return code;
  }
  if (
    error instanceof Error &&
    [
      'Connection terminated due to connection timeout',
      'timeout exceeded when trying to connect',
    ].includes(error.message)
  ) {
    return 'CONNECTION_TIMEOUT';
  }
  return 'UNCLASSIFIED';
}
