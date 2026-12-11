export interface TrainingAssignmentDirectoryEntry {
  advisorId: string;
  firstName: string | null;
  lastName: string | null;
  documentId: string | null;
  documentTitle: string | null;
}

export interface TrainingFormadorDashboardSummary {
  materialCount: number;
  advisorCount: number;
  quizCount: number;
}

export interface TrainingAsesorDashboardSummary {
  materialCount: number;
  pendingQuizCount: number;
}
