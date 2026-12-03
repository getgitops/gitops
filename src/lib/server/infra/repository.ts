import { getGitDb } from '#lib/server/gitdb';
export class Repository {
  protected get db() {
    return getGitDb();
  }

  protected toDomain(row: any): any {
    return row;
  }

  protected toJSON(row: any): any {
    return row;
  }
}
