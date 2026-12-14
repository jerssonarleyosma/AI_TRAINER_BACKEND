// Preparado para el runner aislado. No lee .env ni acepta conexiones remotas.
import assert from 'node:assert/strict';
import { Pool, type PoolClient } from 'pg';
import {
  examAttemptSchema,
  examCheckpointConfigurationSchema,
  examPreviewSchema,
} from '../src/schemas/exam.schema.js';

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
const stranger = '00000000-0000-4000-8000-000000000103';
const otherAdvisor = '00000000-0000-4000-8000-000000000105';
const document = '80000000-0000-4000-8000-000000000001';
const quiz = '81000000-0000-4000-8000-000000000001';
const lesson = '82000000-0000-4000-8000-000000000001';
const duplicate = '82000000-0000-4000-8000-000000000002';
const checkpoint = {
  question: 'Checkpoint existente',
  options: ['Incorrecta', 'Correcta'],
  correctIndex: 1,
  expectedAnswer: 'Correcta',
  feedback: 'La segunda opción es correcta.',
};
async function asUser<T>(
  user: string,
  action: (c: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await owner.connect();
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
  user: string,
  expression: string,
  args: unknown[] = [],
): Promise<unknown> {
  return asUser(
    user,
    async (c) =>
      (await c.query<{ value: unknown }>(`select ${expression} as value`, args))
        .rows[0]?.value,
  );
}
const preview = async () =>
  examPreviewSchema.parse(
    await rpc(advisor, 'public.training_exam_preview($1)', [document]),
  );
try {
  await owner.query(
    'insert into public.training_documents(id,title,created_by,status) values($1,$2,$3,$4)',
    [document, 'Curso ficticio con checkpoints', teacher, 'published'],
  );
  await owner.query(
    'insert into public.training_document_assignments values($1,$2)',
    [advisor, document],
  );
  await owner.query(
    `insert into public.training_quizzes(id,document_id,question,options,correct_index,explanation,difficulty)
     values($1,$2,'Banco existente','["A","B"]',0,'A es correcta.','basico')`,
    [quiz, document],
  );
  await owner.query(
    `insert into public.training_lessons(id,document_id,lesson_order,title,checkpoint_question,estimated_minutes)
     values($1,$2,1,'Lección',$3,999),($4,$2,2,'Duplicado exacto',$5,999)`,
    [
      lesson,
      document,
      checkpoint,
      duplicate,
      {
        question: 'Banco existente',
        options: ['A', 'B'],
        correctIndex: 0,
        expectedAnswer: 'A',
        feedback: 'A es correcta.',
      },
    ],
  );
  const attemptsBefore = (
    await owner.query<{ count: string }>(
      'select count(*) from app_private.exam_attempts',
    )
  ).rows[0];
  assert.deepEqual(await preview(), {
    documentId: document,
    ready: false,
    questionCount: 2,
    durationSeconds: null,
  });
  assert.deepEqual(
    (
      await owner.query<{ count: string }>(
        'select count(*) from app_private.exam_attempts',
      )
    ).rows[0],
    attemptsBefore,
  );
  await assert.rejects(
    rpc(otherAdvisor, 'public.training_exam_preview($1)', [document]),
    { code: 'P0002' },
  );
  await assert.rejects(
    rpc(advisor, 'public.training_exam_checkpoint_configuration($1)', [
      document,
    ]),
    { code: 'P0002' },
  );
  await assert.rejects(
    rpc(stranger, 'public.training_exam_configure_checkpoint($1,45)', [lesson]),
    { code: 'P0002' },
  );
  await assert.rejects(
    rpc(advisor, 'app_private.exam_sources($1)', [document]),
    { code: '42501' },
  );
  await assert.rejects(
    rpc(advisor, '(select count(*) from app_private.exam_checkpoint_settings)'),
    { code: '42501' },
  );
  await assert.rejects(
    rpc(advisor, 'public.training_exam_start($1)', [document]),
    { message: 'EXAM_NOT_CONFIGURED' },
  );
  await rpc(teacher, 'public.training_exam_configure_question($1,$2)', [
    quiz,
    {
      questionType: 'single_choice',
      question: 'Banco existente',
      options: ['A', 'B'],
      correctIndices: [0],
      referenceAnswer: '',
      rubric: '',
      explanation: 'A es correcta.',
      difficulty: 'basico',
      durationSeconds: 60,
    },
  ]);
  await assert.rejects(
    rpc(teacher, 'public.training_exam_configure_checkpoint($1,14)', [lesson]),
    { code: '22023' },
  );
  await rpc(teacher, 'public.training_exam_configure_checkpoint($1,45)', [
    lesson,
  ]);
  const configuration = examCheckpointConfigurationSchema.parse(
    await rpc(teacher, 'public.training_exam_checkpoint_configuration($1)', [
      document,
    ]),
  );
  assert.equal(
    configuration.checkpoints.find((x) => x.lessonId === duplicate)
      ?.includedInExam,
    false,
  );
  assert.equal(
    configuration.checkpoints.find((x) => x.lessonId === lesson)?.valid,
    true,
  );
  assert.deepEqual(await preview(), {
    documentId: document,
    ready: true,
    questionCount: 2,
    durationSeconds: 105,
  });
  // Un índice corrupto bloquea inicio; no se adivina una solución.
  await owner.query(
    'update public.training_lessons set checkpoint_question=$2 where id=$1',
    [lesson, { ...checkpoint, correctIndex: 8 }],
  );
  assert.equal((await preview()).ready, false);
  await assert.rejects(
    rpc(advisor, 'public.training_exam_start($1)', [document]),
    { message: 'EXAM_NOT_CONFIGURED' },
  );
  await owner.query(
    'update public.training_lessons set checkpoint_question=$2 where id=$1',
    [lesson, checkpoint],
  );
  // El límite de 50 considera banco + checkpoints y no devuelve una suma parcial.
  await owner.query(
    `insert into public.training_lessons(id,document_id,lesson_order,checkpoint_question)
     select gen_random_uuid(),$1,100+n,$2 from generate_series(1,49) n`,
    [document, checkpoint],
  );
  assert.deepEqual(await preview(), {
    documentId: document,
    ready: false,
    questionCount: 51,
    durationSeconds: null,
  });
  await owner.query(
    'delete from public.training_lessons where document_id=$1 and lesson_order>=100',
    [document],
  );
  const attemptId = await rpc(advisor, 'public.training_exam_start($1)', [
    document,
  ]);
  const attempt = examAttemptSchema.parse(
    await rpc(advisor, 'public.training_exam_get($1)', [attemptId]),
  );
  assert.equal(attempt.questions.length, 2);
  assert.equal(
    Date.parse(attempt.expiresAt) - Date.parse(attempt.startedAt),
    105000,
  );
  assert(!JSON.stringify(attempt).includes('correctIndices'));
  const cp = attempt.questions.find((q) => q.question === checkpoint.question);
  assert(cp);
  await assert.rejects(
    rpc(advisor, 'public.training_get_curriculum($1)', [document]),
    { message: 'EXAM_IN_PROGRESS' },
  );
  await assert.rejects(
    rpc(advisor, 'public.training_submit_checkpoint($1,1)', [lesson]),
    { message: 'EXAM_IN_PROGRESS' },
  );
  // Ediciones futuras no alteran el plazo o las soluciones del snapshot activo.
  await rpc(teacher, 'public.training_exam_configure_checkpoint($1,90)', [
    lesson,
  ]);
  await owner.query(
    'update public.training_lessons set checkpoint_question=$2 where id=$1',
    [lesson, { ...checkpoint, correctIndex: 0 }],
  );
  for (const q of attempt.questions) {
    await rpc(advisor, 'public.training_exam_save($1,$2,$3,0)', [
      attempt.id,
      q.id,
      { selectedIndices: [q.id === cp.id ? 1 : 0] },
    ]);
  }
  const graded = examAttemptSchema.parse(
    await rpc(advisor, 'public.training_exam_submit($1)', [attempt.id]),
  );
  assert.equal(graded.grade, 10);
  assert.equal(graded.status, 'graded');
  assert.equal(
    Date.parse(graded.expiresAt) - Date.parse(graded.startedAt),
    105000,
  );
  await rpc(advisor, 'public.training_get_curriculum($1)', [document]);
  await owner.query('delete from public.training_lessons where id=$1', [
    lesson,
  ]);
  const history = examAttemptSchema.parse(
    await rpc(advisor, 'public.training_exam_get($1)', [attempt.id]),
  );
  assert.equal(
    history.questions.find((q) => q.id === cp.id)?.question,
    checkpoint.question,
  );
  assert.equal(history.grade, 10);
  await owner.query(
    `insert into public.training_lessons(id,document_id,lesson_order,title,checkpoint_question)
     values($1,$2,1,'Lección recreada solo en fixture',$3)`,
    [lesson, document, checkpoint],
  );
  await rpc(teacher, 'public.training_exam_configure_checkpoint($1,45)', [
    lesson,
  ]);
  // Al vencer sin responder el checkpoint cuenta como incorrecto, igual al banco.
  const expiredId = await rpc(advisor, 'public.training_exam_start($1)', [
    document,
  ]);
  await owner.query(
    `update app_private.exam_attempts set started_at=clock_timestamp()-interval '2 minutes',
     expires_at=clock_timestamp()-interval '1 minute' where id=$1`,
    [expiredId],
  );
  const expired = examAttemptSchema.parse(
    await rpc(advisor, 'public.training_exam_get($1)', [expiredId]),
  );
  assert.equal(expired.status, 'graded');
  assert.equal(expired.grade, 1);
  await owner.query('update app_private.exam_settings set enabled=false');
  await assert.rejects(preview(), { message: 'EXAMS_DISABLED' });
  console.info(
    'PASS: preview sin filtraciones, checkpoints reutilizados, permisos, validación, duración y snapshots',
  );
} finally {
  await owner.end();
}
