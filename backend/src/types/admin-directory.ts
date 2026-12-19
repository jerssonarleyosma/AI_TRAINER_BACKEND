export const adminRoles = ['admin', 'gerente', 'formador', 'asesor', 'staff'] as const;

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

export interface CreateAdminUserInput {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  role: AdminRole;
}

export interface AdminRoleDirectoryReader {
  getRoleCounts(accessToken: string): Promise<AdminRoleCount[]>;
  getUsersForRole(
    role: AdminRole,
    accessToken: string,
  ): Promise<AdminRoleUser[]>;
  setUserRole(
    userId: string,
    role: AdminRole,
    accessToken: string,
  ): Promise<void>;
  createUser(
    input: CreateAdminUserInput,
    accessToken: string,
  ): Promise<AdminRoleUser>;
  deleteUser(userId: string): Promise<void>;
}
