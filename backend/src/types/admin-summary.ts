export interface AdminDashboardSummary {
  userCount: number;
  documentCount: number;
  sessionsToday: number;
}

export interface AdminDashboardSummaryReader {
  getSummary(
    accessToken: string,
    sessionStart: Date,
    sessionEnd: Date,
  ): Promise<AdminDashboardSummary>;
}

export interface AdminDashboardUserCounter {
  countUsers(accessToken: string): Promise<number>;
}
