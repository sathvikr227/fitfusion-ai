// Supabase (PostgREST) returns at most 1000 rows per request, silently. A
// user with more rows than that (meal_logs reaches it after ~9 months of
// 4 meals a day) lost the newest rows from every unbounded, oldest-first
// query: the Analytics intake chart went blank after the cut-off and the
// anomaly detector flagged the half-loaded last day as "low intake".
//
// fetchAllRows pages through with .range() until a short page comes back.
// The query must have a stable order (add a unique column such as "id" as a
// final tie-breaker) so pages neither overlap nor skip rows.

type PageResult<T> = { data: T[] | null; error: { message: string } | null }

export const SUPABASE_PAGE_SIZE = 1000

export async function fetchAllRows<T>(
  page: (from: number, to: number) => PromiseLike<PageResult<T>>,
  pageSize = SUPABASE_PAGE_SIZE,
  maxRows = 100_000
): Promise<{ data: T[]; error: { message: string } | null }> {
  const rows: T[] = []
  for (let from = 0; from < maxRows; from += pageSize) {
    const { data, error } = await page(from, from + pageSize - 1)
    if (error) return { data: rows, error }
    const batch = data ?? []
    rows.push(...batch)
    if (batch.length < pageSize) break
  }
  return { data: rows, error: null }
}
