/**
 * The name a spec's migration got in the folder `writeMigrations` wrote last: the tag itself in a
 * drizzle-kit 0.x folder, `<timestamp>_<tag>` in a 1.x one. Specs shared by both runs compare tags
 * through `migrationNames.of('0001_x')`.
 */
export const migrationNames = {
  byTag: new Map<string, string>(),
  of(tag: string): string {
    return this.byTag.get(tag) ?? tag;
  },
};
