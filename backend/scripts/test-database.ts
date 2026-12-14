import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// No lee .env ni acepta destinos remotos. Cada ejecución crea su propio cluster.
const binaryDirectory = resolve(
  process.argv[2] ?? '/usr/lib/postgresql/16/bin',
);
const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const temporaryRoot = '/tmp/opencode';

for (const binary of ['initdb', 'pg_ctl', 'psql']) {
  if (!existsSync(join(binaryDirectory, binary))) {
    throw new Error(
      `Falta ${binary}. Instala PostgreSQL local o pasa su directorio bin: npm run test:db -- /ruta/bin`,
    );
  }
}

mkdirSync(temporaryRoot, { recursive: true });
const workspace = mkdtempSync(join(temporaryRoot, 'ai-trainer-db-'));
const dataDirectory = join(workspace, 'data');
const socketDirectory = join(workspace, 'socket');
mkdirSync(socketDirectory, { mode: 0o700 });

function run(binary: string, args: string[]) {
  execFileSync(join(binaryDirectory, binary), args, {
    stdio: 'inherit',
    timeout: 60000,
  });
}

function runSql(relativeFile: string) {
  run('psql', [
    '--no-psqlrc',
    '--host',
    socketDirectory,
    '--port',
    '5432',
    '--username',
    'postgres',
    '--dbname',
    'postgres',
    '--set',
    'ON_ERROR_STOP=1',
    '--file',
    join(repositoryRoot, relativeFile),
  ]);
}

try {
  run('initdb', [
    '--pgdata',
    dataDirectory,
    '--username',
    'postgres',
    '--auth',
    'trust',
    '--no-locale',
    '--encoding',
    'UTF8',
  ]);
  run('pg_ctl', [
    '--pgdata',
    dataDirectory,
    '--log',
    join(workspace, 'postgres.log'),
    '--options',
    `-F -k ${socketDirectory} -c listen_addresses=''`,
    '--wait',
    'start',
  ]);
  runSql('supabase/tests/support/bootstrap.sql');
  const migrationsDirectory = join(repositoryRoot, 'supabase/migrations');
  for (const migration of readdirSync(migrationsDirectory)
    .filter((name) => /^\d{14}_.+\.sql$/.test(name))
    .sort()) {
    runSql(`supabase/migrations/${migration}`);
  }
  runSql('supabase/verification/schema.sql');
  runSql('supabase/tests/profiles.sql');
  runSql('supabase/tests/support/session-fixtures.sql');
  runSql('supabase/tests/sessions.sql');
  execFileSync(
    process.execPath,
    [
      '--import',
      'tsx',
      join(repositoryRoot, 'backend/scripts/test-session-database.ts'),
      socketDirectory,
    ],
    { stdio: 'inherit', timeout: 60000 },
  );
  console.info('SQL y pruebas de grants/RLS correctos en PostgreSQL temporal.');
  runSql('supabase/tests/support/exams-baseline.sql');
  runSql('supabase/patches/20261213000000_final_exams.sql');
  execFileSync(
    process.execPath,
    [
      '--import',
      'tsx',
      join(repositoryRoot, 'backend/scripts/test-exams-database.ts'),
      socketDirectory,
    ],
    { stdio: 'inherit', timeout: 60000 },
  );
  if (process.argv.includes('--with-vector')) {
    runSql('supabase/tests/support/exams-vector-baseline.sql');
    runSql('supabase/patches/20261213010000_final_exam_integrations.sql');
    execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        join(repositoryRoot, 'backend/scripts/test-exam-integrations.ts'),
        socketDirectory,
      ],
      { stdio: 'inherit', timeout: 60000 },
    );
    runSql('supabase/patches/20261214000000_exam_checkpoints_preview.sql');
    execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        join(repositoryRoot, 'backend/scripts/test-exam-checkpoints.ts'),
        socketDirectory,
      ],
      { stdio: 'inherit', timeout: 60000 },
    );
  }
} finally {
  // Solo borrar el directorio único creado por esta ejecución, tras parar PG.
  if (existsSync(join(dataDirectory, 'postmaster.pid'))) {
    run('pg_ctl', [
      '--pgdata',
      dataDirectory,
      '--mode',
      'immediate',
      '--wait',
      'stop',
    ]);
  }
  rmSync(workspace, { recursive: true, force: true });
}
