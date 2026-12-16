import type {
  AuthReadinessStage,
  DatabaseDiagnosticCode,
} from './database-diagnostic.js';
import type { AiDiagnosticStage, AiValidationIssue } from './ai-diagnostic.js';
import type {
  TrainingDatabaseCode,
  TrainingDatabaseReason,
  TrainingDatabaseStage,
} from './training-database-diagnostic.js';

interface LogEntry {
  event:
    | 'server_started'
    | 'server_closed'
    | 'startup_failed'
    | 'request_failed'
    | 'session_storage_failed'
    | 'auth_readiness_passed'
    | 'auth_readiness_failed'
    | 'training_ai_failed'
    | 'training_database_failed'
    | 'uncaught_exception'
    | 'unhandled_rejection';
  statusCode?: number;
  method?: string;
  path?: string;
  errorCode?: string;
  message?: string;
  stack?: string;
  port?: number;
  check?: AuthReadinessStage;
  code?: DatabaseDiagnosticCode;
  reason?:
    | 'configuration_invalid'
    | 'initialization_failed'
    | 'port_in_use'
    | 'listen_failed';
  configurationFields?: string[];
  aiStage?: AiDiagnosticStage;
  aiEndpoint?: 'embeddings' | 'chat/completions';
  upstreamStatus?: number;
  examMode?: boolean;
  validationIssues?: AiValidationIssue[];
  trainingDatabaseCode?: TrainingDatabaseCode;
  trainingDatabaseReason?: TrainingDatabaseReason;
  trainingDatabaseStage?: TrainingDatabaseStage;
  trainingRpc?: 'training_replace_ingestion' | 'training_replace_ingestion_v2';
}

export interface Logger {
  info(entry: LogEntry): void;
  error(entry: LogEntry): void;
}

// La interfaz solo acepta campos permitidos, nunca solicitudes o errores crudos.
export const logger: Logger = {
  info(entry) {
    console.info(
      JSON.stringify({
        ...entry,
        level: 'info',
        time: new Date().toISOString(),
      }),
    );
  },
  error(entry) {
    console.error(
      JSON.stringify({
        ...entry,
        level: 'error',
        time: new Date().toISOString(),
      }),
    );
  },
};
