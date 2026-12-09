import type { TrainingDocument } from '../schemas/training.schema.js';
import type {
  AdminDashboardUserCounter,
  AdminDashboardSummaryReader,
} from '../types/admin-summary.js';
import type { SessionStore } from '../types/session.js';

type TrainingDocumentReader = {
  listDocuments(accessToken: string): Promise<TrainingDocument[]>;
};

export class AdminDashboardService implements AdminDashboardSummaryReader {
  constructor(
    private readonly userCounter: AdminDashboardUserCounter,
    private readonly documents: TrainingDocumentReader,
    private readonly sessions: Pick<SessionStore, 'countLoginSessions'>,
  ) {}

  async getSummary(accessToken: string, sessionStart: Date, sessionEnd: Date) {
    const [userCount, documents, sessionsToday] = await Promise.all([
      this.userCounter.countUsers(accessToken),
      this.documents.listDocuments(accessToken),
      this.sessions.countLoginSessions(sessionStart, sessionEnd),
    ]);

    return {
      userCount,
      documentCount: documents.length,
      sessionsToday,
    };
  }
}
