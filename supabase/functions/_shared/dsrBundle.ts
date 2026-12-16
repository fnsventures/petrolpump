// DSR rows for a report range plus the receipt history that prices it (buying rate context).
// Shared by get-pl-data and get-reports-data; they differ only in the column list.
import { fetchAll } from "./pageQuery.ts";

/** History-only rows for buying-rate context — keep payload small. */
const DSR_SELECT_RECEIPT =
  "date, product, receipts, buying_price_per_litre, purchase_delivery_per_kl, purchase_lfr_per_kl";
const RECEIPT_LOOKBACK_PRODUCTS = ["petrol", "diesel"];

export interface DsrRow {
  date: string;
  product: string;
  receipts?: number | null;
  buying_price_per_litre?: number | null;
  [column: string]: unknown;
}

export function extractReceiptRows(rows: DsrRow[]) {
  return (rows ?? [])
    .filter((row) => {
      if (Number(row.receipts ?? 0) <= 0) return false;
      const rate = Number(row.buying_price_per_litre);
      return Number.isFinite(rate) && rate > 0;
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}

/** Latest priced receipt before startDate per product (≤2 rows). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchLatestReceiptsBefore(supabase: any, startDate: string, receiptStart: string) {
  const results = await Promise.all(
    RECEIPT_LOOKBACK_PRODUCTS.map((product) =>
      supabase
        .from("dsr_cost")
        .select(DSR_SELECT_RECEIPT)
        .eq("product", product)
        .gte("date", receiptStart)
        .lt("date", startDate)
        .gt("receipts", 0)
        .gt("buying_price_per_litre", 0)
        .order("date", { ascending: false })
        .limit(1)
    )
  );
  const error = results.find((r: { error?: { message?: string } }) => r.error)?.error;
  if (error) {
    return { data: [] as DsrRow[], error: error.message as string };
  }
  return {
    data: results.flatMap((r: { data?: DsrRow[] | null }) => r.data ?? []) as DsrRow[],
    error: null as string | null,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function fetchDsrBundle(
  supabase: any,
  startDate: string,
  endDate: string,
  receiptStart: string,
  select: string
) {
  if (receiptStart < startDate) {
    const [rangeResult, receiptResult] = await Promise.all([
      fetchAll(() =>
        supabase
          .from("dsr_cost")
          .select(select)
          .gte("date", startDate)
          .lte("date", endDate)
          .order("date", { ascending: true })
          .order("product", { ascending: true })
      ),
      fetchLatestReceiptsBefore(supabase, startDate, receiptStart),
    ]);

    const error = rangeResult.error?.message ?? receiptResult.error;
    if (error) {
      return { dsrRows: null, receiptRows: null, error: error as string };
    }

    const rangeRows = (rangeResult.data ?? []) as DsrRow[];
    const allDsr = [...(receiptResult.data ?? []), ...rangeRows];
    return {
      dsrRows: rangeRows,
      receiptRows: extractReceiptRows(allDsr),
      error: null,
    };
  }

  const { data, error } = await fetchAll(() =>
    supabase
      .from("dsr_cost")
      .select(select)
      .gte("date", receiptStart)
      .lte("date", endDate)
      .order("date", { ascending: true })
      .order("product", { ascending: true })
  );

  if (error) {
    return { dsrRows: null, receiptRows: null, error: error.message as string };
  }

  const allDsr = (data ?? []) as DsrRow[];
  return {
    dsrRows: allDsr.filter((row) => row.date >= startDate && row.date <= endDate),
    receiptRows: extractReceiptRows(allDsr),
    error: null,
  };
}
