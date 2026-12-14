import assert from 'node:assert/strict';
import { Pool, type PoolClient } from 'pg';

const host = process.argv[2];
if (
  !host?.startsWith('/tmp/opencode/ai-trainer-db-') ||
  !host.endsWith('/socket')
)
  throw new Error('Solo se permite el cluster temporal del runner local.');
const owner = new Pool({
  host,
  database: 'postgres',
  port: 5432,
  user: 'postgres',
  ssl: false,
  max: 1,
});
const second = new Pool({
  host,
  database: 'postgres',
  port: 5432,
  user: 'postgres',
  ssl: false,
  max: 1,
});
const ids = {
  teacher: '00000000-0000-4000-8000-000000000101',
  advisor: '00000000-0000-4000-8000-000000000102',
  otherTeacher: '00000000-0000-4000-8000-000000000103',
  admin: '00000000-0000-4000-8000-000000000104',
  otherAdvisor: '00000000-0000-4000-8000-000000000105',
  document: '40000000-0000-4000-8000-000000000001',
};
const quiz = (n: number) =>
  `50000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

async function asUser<T>(
  user: string,
  action: (client: PoolClient) => Promise<T>,
  pool = owner,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query("select set_config('request.jwt.claims',$1,true)", [
      JSON.stringify({ sub: user, role: 'authenticated' }),
    ]);
    await client.query('set local role authenticated');
    const result = await action(client);
    await client.query('commit');
    return result;
  } catch (error: unknown) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}
async function rpc(
  client: PoolClient,
  sql: string,
  args: unknown[] = [],
): Promise<unknown> {
  const result = await client.query<{ value: unknown }>(
    `select ${sql} as value`,
    args,
  );
  return result.rows[0]?.value;
}
const start = (pool = owner) =>
  asUser(
    ids.advisor,
    (c) => rpc(c, 'public.training_exam_start($1)', [ids.document]),
    pool,
  );
const get = (id: string, user = ids.advisor) =>
  asUser(user, (c) => rpc(c, 'public.training_exam_get($1)', [id]));
const uuidSchema = (value: unknown): string => {
  assert.equal(typeof value, 'string');
  return value as string;
};

try {
  await assert.rejects(start(), { code: 'P0001', message: 'EXAMS_DISABLED' });
  // Solo en fixture local: no prueba la integración pgvector, validada por separado.
  await owner.query(
    'update app_private.exam_settings set enabled=true, integrations_ready=true',
  );
  await assert.rejects(start(), { message: 'EXAM_NOT_CONFIGURED' });
  const definitions = [
    {
      questionType: 'single_choice',
      options: ['A', 'B'],
      correctIndices: [0],
      referenceAnswer: '',
      rubric: '',
    },
    {
      questionType: 'multiple_choice',
      options: ['A', 'B', 'C'],
      correctIndices: [0, 2],
      referenceAnswer: '',
      rubric: '',
    },
    {
      questionType: 'true_false',
      options: ['Verdadero', 'Falso'],
      correctIndices: [0],
      referenceAnswer: '',
      rubric: '',
    },
    {
      questionType: 'open_text',
      options: [],
      correctIndices: [],
      referenceAnswer: 'Verificar identidad.',
      rubric: 'Debe mencionar verificar identidad.',
    },
  ];
  for (const [i, d] of definitions.entries()) {
    await asUser(ids.teacher, (c) =>
      rpc(c, 'public.training_exam_configure_question($1,$2)', [
        quiz(i + 1),
        {
          ...d,
          question: `Pregunta ${i + 1}`,
          durationSeconds: 60,
          explanation: 'Explicación',
          difficulty: 'basico',
        },
      ]),
    );
  }
  await assert.rejects(
    asUser(ids.otherAdvisor, (c) =>
      rpc(c, 'public.training_exam_start($1)', [ids.document]),
    ),
    { code: 'P0002' },
  );
  const attempts = await Promise.allSettled([start(), start(second)]);
  if (!attempts.some((r) => r.status === 'fulfilled')) console.error(attempts);
  assert.equal(attempts.filter((r) => r.status === 'fulfilled').length, 1);
  const first = attempts.find((r) => r.status === 'fulfilled');
  assert(first?.status === 'fulfilled');
  const id = uuidSchema(first.value);
  await assert.rejects(
    asUser(ids.advisor, (c) => rpc(c, 'public.training_assert_chat_allowed()')),
    { code: 'P0001', message: 'EXAM_IN_PROGRESS' },
  );
  await assert.rejects(get(id, ids.otherAdvisor), { code: 'P0002' });
  const { z } = await import('zod');
  const view = z.object({
    status: z.string(),
    grade: z.number().nullable(),
    startedAt: z.string(),
    expiresAt: z.string(),
    questions: z.array(
      z.object({ id: z.uuid(), submissionId: z.uuid(), revision: z.number() }),
    ),
  });
  const initial = view.parse(await get(id));
  assert.equal(
    new Date(initial.expiresAt).getTime() -
      new Date(initial.startedAt).getTime(),
    240000,
  );
  assert(!JSON.stringify(await get(id)).includes('correctIndices'));
  assert(!JSON.stringify(await get(id)).includes('rubric'));
  const answers = [
    { selectedIndices: [0] },
    { selectedIndices: [0] },
    { value: true },
    { text: 'Verificar identidad.' },
  ];
  for (const [i, q] of initial.questions.entries()) {
    await asUser(ids.advisor, (c) =>
      rpc(c, 'public.training_exam_save($1,$2,$3,$4)', [
        id,
        q.id,
        answers[i],
        0,
      ]),
    );
  }
  await assert.rejects(
    asUser(ids.advisor, (c) =>
      rpc(c, 'public.training_exam_save($1,$2,$3,$4)', [
        id,
        initial.questions[0]!.id,
        { selectedIndices: [0] },
        0,
      ]),
    ),
    { message: 'EXAM_REVISION_CONFLICT' },
  );
  const submitted = view.parse(
    await asUser(ids.advisor, (c) =>
      rpc(c, 'public.training_exam_submit($1)', [id]),
    ),
  );
  assert.equal(submitted.status, 'pending_review');
  assert.equal(submitted.grade, null);
  await asUser(ids.advisor, (c) =>
    rpc(c, 'public.training_assert_chat_allowed()'),
  );
  const open = initial.questions[3]!;
  await assert.rejects(
    asUser(ids.advisor, (c) =>
      rpc(c, 'public.training_exam_review_material($1)', [open.submissionId]),
    ),
    { code: 'P0002' },
  );
  await assert.rejects(
    asUser(ids.otherTeacher, (c) =>
      rpc(c, 'public.training_exam_review_material($1)', [open.submissionId]),
    ),
    { code: 'P0002' },
  );
  const suggestion = uuidSchema(
    await asUser(ids.teacher, (c) =>
      rpc(c, 'public.training_exam_store_suggestion($1,$2,$3)', [
        open.submissionId,
        1,
        { suggestedCorrect: true, reason: 'Cumple el criterio de identidad.' },
      ]),
    ),
  );
  assert.equal(view.parse(await get(id)).grade, null);
  const graded = view.parse(
    await asUser(ids.teacher, (c) =>
      rpc(c, 'public.training_exam_review($1,$2,$3,$4,$5)', [
        open.submissionId,
        1,
        false,
        'No cumple el criterio.',
        suggestion,
      ]),
    ),
  );
  assert.equal(graded.status, 'graded');
  assert.equal(graded.grade, 5);
  await assert.rejects(
    asUser(ids.teacher, (c) =>
      rpc(c, 'public.training_exam_review($1,$2,$3,$4,$5)', [
        open.submissionId,
        1,
        true,
        'Doble confirmación',
        null,
      ]),
    ),
    { message: 'REVIEW_CLOSED' },
  );
  // Nuevos intentos ilimitados; timeout entrega respuestas guardadas y abre el chat.
  const secondId = uuidSchema(await start());
  await owner.query(
    "update app_private.exam_attempts set started_at=clock_timestamp()-interval '300 seconds', expires_at=clock_timestamp()-interval '1 second' where id=$1",
    [secondId],
  );
  await asUser(ids.advisor, (c) =>
    rpc(c, 'public.training_assert_chat_allowed()'),
  );
  assert.equal(view.parse(await get(secondId)).grade, 1);
  const thirdId = uuidSchema(await start());
  const third = view.parse(await get(thirdId));
  await asUser(ids.advisor, (c) =>
    rpc(c, 'public.training_exam_save($1,$2,$3,$4)', [
      thirdId,
      third.questions[0]!.id,
      { selectedIndices: [0] },
      0,
    ]),
  );
  await asUser(ids.advisor, (c) =>
    rpc(c, 'public.training_exam_save($1,$2,$3,$4)', [
      thirdId,
      third.questions[2]!.id,
      { value: true },
      0,
    ]),
  );
  await asUser(ids.advisor, (c) =>
    rpc(c, 'public.training_exam_submit($1)', [thirdId]),
  );
  const history = z
    .array(
      z.object({
        id: z.uuid(),
        isBest: z.boolean(),
        grade: z.number().nullable(),
      }),
    )
    .parse(
      await asUser(ids.advisor, (c) => rpc(c, 'public.training_exam_list()')),
    );
  assert.equal(history.find((h) => h.isBest)?.id, thirdId); // empate en 5: gana el último.
  const fourthId = uuidSchema(await start());
  const fourth = view.parse(await get(fourthId));
  const allCorrect = [
    { selectedIndices: [0] },
    { selectedIndices: [2, 0] },
    { value: true },
    { text: 'Verificar identidad.' },
  ];
  for (const [i, q] of fourth.questions.entries()) {
    await asUser(ids.advisor, (c) =>
      rpc(c, 'public.training_exam_save($1,$2,$3,$4)', [
        fourthId,
        q.id,
        allCorrect[i],
        0,
      ]),
    );
  }
  await asUser(ids.advisor, (c) =>
    rpc(c, 'public.training_exam_submit($1)', [fourthId]),
  );
  // Incluso un asesor con rol admin adicional no puede confirmar su propia nota.
  await owner.query(
    "insert into public.user_roles(user_id,role_id) select $1,id from public.roles where name='admin'",
    [ids.advisor],
  );
  await assert.rejects(
    asUser(ids.advisor, (c) =>
      rpc(c, 'public.training_exam_review_material($1)', [
        fourth.questions[3]!.submissionId,
      ]),
    ),
    { code: 'P0002' },
  );
  await owner.query(
    "delete from public.user_roles where user_id=$1 and role_id=(select id from public.roles where name='admin')",
    [ids.advisor],
  );
  const ten = view.parse(
    await asUser(ids.admin, (c) =>
      rpc(c, 'public.training_exam_review($1,$2,$3,$4,$5)', [
        fourth.questions[3]!.submissionId,
        1,
        true,
        'Cumple todos los criterios.',
        null,
      ]),
    ),
  );
  assert.equal(ten.grade, 10);
  const before = await owner.query<{ n: number }>(
    'select count(*)::integer as n from public.training_quiz_submissions where attempt_id is not null',
  );
  await owner.query(
    'delete from public.training_quizzes where document_id=$1',
    [ids.document],
  );
  const after = await owner.query<{ n: number }>(
    'select count(*)::integer as n from public.training_quiz_submissions where attempt_id is not null',
  );
  assert.equal(after.rows[0]?.['n'], before.rows[0]?.['n']);
  assert.equal(view.parse(await get(id)).questions.length, 4);
  const legacy = await owner.query<{ legacy_snapshot: unknown }>(
    'select legacy_snapshot from public.training_quiz_submissions where attempt_id is null',
  );
  assert(legacy.rows[0]?.['legacy_snapshot']);
  await assert.rejects(
    asUser(ids.advisor, (c) =>
      c.query('select * from app_private.exam_questions'),
    ),
    { code: '42501' },
  );
  await assert.rejects(
    asUser(ids.advisor, (c) =>
      c.query('select * from public.training_quiz_submissions'),
    ),
    { code: '42501' },
  );
  console.info(
    'PASS: exámenes SQL reales: concurrencia, permisos, tiempos, revisión humana, empate e historial',
  );
} finally {
  await owner.end();
  await second.end();
}
