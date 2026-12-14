import assert from 'node:assert/strict';
import { Pool, type PoolClient } from 'pg';
import { z } from 'zod';

const host = process.argv[2];
if (
  !host?.startsWith('/tmp/opencode/ai-trainer-db-') ||
  !host.endsWith('/socket')
)
  throw new Error('Solo cluster temporal local.');
const owner = new Pool({
  host,
  database: 'postgres',
  user: 'postgres',
  port: 5432,
  ssl: false,
  max: 1,
});
const teacher = '00000000-0000-4000-8000-000000000101';
const advisor = '00000000-0000-4000-8000-000000000102';
const other = '00000000-0000-4000-8000-000000000105';
const document = '40000000-0000-4000-8000-000000000001';
async function rpc(
  c: PoolClient,
  expression: string,
  args: unknown[] = [],
): Promise<unknown> {
  return (
    await c.query<{ value: unknown }>(`select ${expression} as value`, args)
  ).rows[0]?.value;
}
async function asUser<T>(
  user: string,
  action: (c: PoolClient) => Promise<T>,
): Promise<T> {
  const c = await owner.connect();
  try {
    await c.query('begin');
    await c.query("select set_config('request.jwt.claims',$1,true)", [
      JSON.stringify({ sub: user, role: 'authenticated' }),
    ]);
    await c.query('set local role authenticated');
    const result = await action(c);
    await c.query('commit');
    return result;
  } catch (e: unknown) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}
try {
  const version = await owner.query<{ extversion: string }>(
    "select extversion from pg_extension where extname='vector'",
  );
  console.info(`pgvector local real: ${version.rows[0]?.extversion}`);
  const legacy = await asUser(advisor, (c) =>
    rpc(c, 'public.training_submit_quiz($1,$2)', [
      '70000000-0000-4000-8000-000000000001',
      0,
    ]),
  );
  assert.equal(
    z.object({ is_correct: z.boolean() }).parse(legacy).is_correct,
    true,
  );
  await assert.rejects(
    asUser(advisor, (c) =>
      rpc(c, 'app_private.legacy_training_submit_quiz($1,$2)', [
        '70000000-0000-4000-8000-000000000001',
        0,
      ]),
    ),
    { code: '42501' },
  );
  await owner.query('update app_private.exam_settings set enabled=true');
  await assert.rejects(
    asUser(teacher, (c) =>
      rpc(c, 'public.training_replace_ingestion($1,$2,$3,$4)', [
        document,
        '[]',
        '[]',
        '[]',
      ]),
    ),
    { code: 'P0001', message: 'FINAL_EXAM_REQUIRED' },
  );
  await assert.rejects(
    asUser(advisor, (c) =>
      rpc(c, 'public.training_submit_quiz($1,$2)', [
        '70000000-0000-4000-8000-000000000001',
        0,
      ]),
    ),
    { message: 'FINAL_EXAM_REQUIRED' },
  );
  const vector = JSON.stringify([1, ...Array<number>(1535).fill(0)]);
  const kinds = ['single_choice', 'multiple_choice', 'true_false', 'open_text'];
  const quizzes = kinds.map((kind, i) => ({
    lesson_order: (i % 3) + 1,
    question: `Pregunta ${i}`,
    question_type: kind,
    options:
      kind === 'open_text'
        ? []
        : kind === 'true_false'
          ? ['Verdadero', 'Falso']
          : ['A', 'B'],
    correct_indices:
      kind === 'open_text' ? [] : kind === 'multiple_choice' ? [0, 1] : [0],
    reference_answer: kind === 'open_text' ? 'Referencia' : '',
    rubric: kind === 'open_text' ? 'Criterio' : '',
    explanation: 'Explicación',
    difficulty: 'basico',
    duration_seconds: 60,
  }));
  const lessons = [1, 2, 3].map((n) => ({
    lesson_order: n,
    title: 'Título',
    summary: 'Resumen',
    mentor_script: 'Guion',
    key_points: [],
    critical_errors: [],
    checkpoint_question: {},
    estimated_minutes: 5,
  }));
  await owner.query(
    "update public.training_documents set status='processing' where id=$1",
    [document],
  );
  await asUser(teacher, (c) =>
    rpc(c, 'public.training_replace_ingestion_v2($1,$2,$3,$4)', [
      document,
      JSON.stringify([
        {
          chunk_index: 0,
          section_title: 'Sección',
          content: 'Texto de prueba',
          embedding: vector,
          metadata: {},
        },
      ]),
      JSON.stringify(lessons),
      JSON.stringify(quizzes),
    ]),
  );
  await owner.query(
    "update public.training_documents set status='published' where id=$1",
    [document],
  );
  const matches = z
    .array(z.object({ document_id: z.uuid(), similarity: z.number() }))
    .parse(
      await asUser(advisor, (c) =>
        rpc(
          c,
          '(select jsonb_agg(x) from public.match_document_chunks($1,4,$2) x)',
          [vector, document],
        ),
      ),
    );
  assert.equal(matches.length, 1);
  assert.equal(matches[0]?.similarity, 1);
  const otherMatches = await asUser(other, (c) =>
    rpc(c, '(select count(*) from public.match_document_chunks($1,4,$2))', [
      vector,
      document,
    ]),
  );
  assert.equal(Number(otherMatches), 0);
  const curriculum = z.object({
    quizzes: z.array(z.record(z.string(), z.unknown())),
  });
  const student = curriculum.parse(
    await asUser(advisor, (c) =>
      rpc(c, 'public.training_get_curriculum($1)', [document]),
    ),
  );
  assert.equal(student.quizzes.length, 0);
  const manager = curriculum.parse(
    await asUser(teacher, (c) =>
      rpc(c, 'public.training_get_curriculum($1)', [document]),
    ),
  );
  assert.equal(manager.quizzes.length, 4);
  const open = manager.quizzes.find((q) => q['questionType'] === 'open_text');
  assert(open);
  assert(!('correctIndex' in open));
  assert.equal(open['rubric'], 'Criterio');
  const attempt = z
    .uuid()
    .parse(
      await asUser(advisor, (c) =>
        rpc(c, 'public.training_exam_start($1)', [document]),
      ),
    );
  await assert.rejects(
    asUser(advisor, (c) =>
      rpc(c, '(select count(*) from public.match_document_chunks($1,4,$2))', [
        vector,
        document,
      ]),
    ),
    { message: 'EXAM_IN_PROGRESS' },
  );
  await assert.rejects(
    asUser(advisor, (c) =>
      rpc(c, 'public.training_submit_checkpoint($1,$2)', [
        '70000000-0000-4000-8000-000000000001',
        0,
      ]),
    ),
    { message: 'EXAM_IN_PROGRESS' },
  );
  await asUser(advisor, (c) =>
    rpc(c, 'public.training_exam_submit($1)', [attempt]),
  );
  await asUser(advisor, (c) =>
    rpc(c, '(select count(*) from public.match_document_chunks($1,4,$2))', [
      vector,
      document,
    ]),
  );
  console.info(
    'PASS: segundo parche con pgvector real: ingesta mixta, asignaciones, ACL legacy y bloqueo RAG/checkpoints',
  );
} finally {
  await owner.end();
}
