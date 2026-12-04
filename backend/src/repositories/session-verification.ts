import {
  databaseDiagnosticCode,
  type DatabaseDiagnosticCode,
  type SessionVerificationCheck,
} from '../utils/database-diagnostic.js';

interface VerificationClient {
  query(sql: string): Promise<{ rows: Record<string, unknown>[] }>;
}

export class SessionVerificationError extends Error {
  constructor(
    readonly check: SessionVerificationCheck,
    readonly diagnosticCode: DatabaseDiagnosticCode = 'CHECK_FAILED',
  ) {
    super('No se pudo verificar el almacén de sesiones.');
  }
}

// No lee filas de usuarios ni modifica datos. El llamante gestiona la conexión.
export async function verifySessionDatabase(
  client: VerificationClient,
  includeLoginLimiter = false,
): Promise<void> {
  let check: SessionVerificationCheck = 'transaccion';
  try {
    await client.query('begin read only');
    await client.query("set local statement_timeout = '3000ms'");
    await client.query(
      "set local idle_in_transaction_session_timeout = '10000ms'",
    );
    check = 'cuenta_tecnica';
    const role = await client.query(`
      select current_user = 'backend_sessions_login'
        and rolcanlogin and rolinherit
        and not (rolsuper or rolbypassrls or rolcreatedb or rolcreaterole)
        and pg_has_role(current_user, 'backend_session_worker', 'USAGE') as safe
      from pg_roles where rolname = current_user
    `);
    if (role.rows[0]?.['safe'] !== true)
      throw new SessionVerificationError(check);

    check = 'tabla_permisos_rls';
    const storage = await client.query(`
      select c.relrowsecurity and c.relforcerowsecurity
        and pg_get_userbyid(c.relowner) <> current_user
        and has_schema_privilege(current_user, 'app_private', 'USAGE')
        and not has_schema_privilege(current_user, 'app_private', 'CREATE')
        and has_table_privilege(current_user, c.oid, 'SELECT')
        and has_table_privilege(current_user, c.oid, 'INSERT')
        and has_table_privilege(current_user, c.oid, 'UPDATE')
        and has_table_privilege(current_user, c.oid, 'DELETE')
        and not has_table_privilege(current_user, c.oid, 'TRUNCATE')
        and not has_table_privilege(current_user, (
          select t.oid from pg_class t join pg_namespace n on n.oid = t.relnamespace
          where n.nspname = 'auth' and t.relname = 'users'
        ), 'SELECT')
        and not has_table_privilege(current_user, (
          select t.oid from pg_class t join pg_namespace n on n.oid = t.relnamespace
          where n.nspname = 'auth' and t.relname = 'sessions'
        ), 'SELECT')
        and not exists (
          select 1 from pg_roles r
          where r.rolname in ('anon', 'authenticated', 'service_role')
            and has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE')
        ) as safe
      from pg_class c
      where c.oid = to_regclass('app_private.backend_sessions')
    `);
    if (storage.rows[0]?.['safe'] !== true)
      throw new SessionVerificationError(check);

    check = 'funcion_privada';
    const checker = await client.query(`
      select p.prosecdef
        and pg_get_userbyid(p.proowner) <> current_user
        and exists (
          select 1 from unnest(p.proconfig) setting
          where setting in ('search_path=""', 'search_path=')
        )
        and has_function_privilege(current_user, p.oid, 'EXECUTE')
        and not exists (
          select 1 from pg_roles r
          where r.rolname in ('anon', 'authenticated', 'service_role')
            and has_function_privilege(r.oid, p.oid, 'EXECUTE')
        ) as safe
      from pg_proc p
      where p.oid = to_regprocedure('app_private.auth_session_exists(uuid,uuid)')
    `);
    if (checker.rows[0]?.['safe'] !== true)
      throw new SessionVerificationError(check);

    check = 'columnas';
    await client.query(`
      select id, secret_hash, user_id, provider_session_id, purpose,
        encrypted_tokens, expires_at, revoked_at, created_at, updated_at
      from app_private.backend_sessions limit 0
    `);
    check = 'ejecucion_funcion';
    const result = await client.query(`
      select app_private.auth_session_exists(null::uuid, null::uuid) as active
    `);
    if (result.rows[0]?.['active'] !== false)
      throw new SessionVerificationError(check);
    if (includeLoginLimiter) {
      check = 'limite_login';
      const limiter = await client.query(`
        select c.relrowsecurity and c.relforcerowsecurity
          and pg_get_userbyid(c.relowner) <> current_user
          and has_table_privilege(current_user, c.oid, 'SELECT')
          and has_table_privilege(current_user, c.oid, 'INSERT')
          and has_table_privilege(current_user, c.oid, 'UPDATE')
          and not has_table_privilege(current_user, c.oid, 'DELETE,TRUNCATE')
          and not exists (
            select 1 from pg_roles r
            where r.rolname in ('anon', 'authenticated', 'service_role')
              and has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE')
          ) as safe
        from pg_class c
        where c.oid = to_regclass('app_private.login_rate_limits')
      `);
      if (limiter.rows[0]?.['safe'] !== true)
        throw new SessionVerificationError(check);
      await client.query(`
        select bucket_key, attempts, window_ends_at
        from app_private.login_rate_limits limit 0
      `);
    }
    check = 'fin_transaccion';
    await client.query('rollback');
  } catch (error: unknown) {
    try {
      await client.query('rollback');
    } catch {
      // El proceso cerrará el pool; nunca publicar el error crudo del driver.
    }
    throw new SessionVerificationError(
      check,
      error instanceof SessionVerificationError
        ? error.diagnosticCode
        : databaseDiagnosticCode(error),
    );
  }
}
