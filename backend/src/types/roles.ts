export interface UserRoleReader {
  getForUser(userId: string, accessToken: string): Promise<string[]>;
}
