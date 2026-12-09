export const adminRoles = ['admin', 'formador', 'asesor'] as const;

export type AdminRole = (typeof adminRoles)[number];

export interface AdminRoleCount {
  role: AdminRole;
  userCount: number;
}

export interface AdminRoleUser {
  id: string;
  firstName: string | null;
  lastName: string | null;
  avatarUrl: string | null;
}

export interface AdminRoleDirectoryReader {
  getRoleCounts(accessToken: string): Promise<AdminRoleCount[]>;
  getUsersForRole(
    role: AdminRole,
    accessToken: string,
  ): Promise<AdminRoleUser[]>;
}
