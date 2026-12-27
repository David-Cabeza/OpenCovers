import { sql, type AnyColumn, type SQL } from "drizzle-orm";

/**
 * `column = any($1::text[])`: the values travel as one bind parameter. Use it instead of `inArray` wherever a tenant
 * decides how many values there are (a merged family, a guest's reservations): `inArray` binds one parameter per
 * value, and PostgreSQL refuses a statement with more than 65,535.
 */
export function anyOf(column: AnyColumn | SQL, values: readonly string[]): SQL {
  return sql`${column} = any(${sql.param(values)}::text[])`;
}
