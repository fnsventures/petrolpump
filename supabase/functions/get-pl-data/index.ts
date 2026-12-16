// Supabase Edge Function: get-pl-data
// Bundles DSR (with receipt-history split), expenses, and lube sales for dashboard P&L.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.94.1?target=denonext";
import { LOOKUP_ROW_LIMIT } from "../_shared/pageQuery.ts";
import { withCors, corsHeaders } from "../_shared/cors.ts";
import { fetchDsrBundle } from "../_shared/dsrBundle.ts";

const DSR_SELECT_PL =
  "id, date, product, total_sales, testing, petrol_rate, diesel_rate, receipts, buying_price_per_litre, supplier_invoice_no, supplier_gstin, invoice_document_id, purchase_delivery_per_kl, purchase_lfr_per_kl";
const DEFAULT_RECEIPT_HISTORY_START = "2000-01-01";

interface PlRequest {
  startDate: string;
  endDate: string;
  receiptHistoryStart?: string;
}

interface DsrRow {
  id?: string;
  date: string;
  product: string;
  total_sales?: number | null;
  testing?: number | null;
  petrol_rate?: number | null;
  diesel_rate?: number | null;
  receipts?: number | null;
  buying_price_per_litre?: number | null;
}

interface PlResponse {
  dsrRows: DsrRow[];
  receiptRows: DsrRow[];
  expenseRows: unknown[] | null;
  expenseCategories: unknown[] | null;
  lubeSales: number;
  lubeCogs: number;
  errors: {
    dsr: string | null;
    expense: string | null;
    lube: string | null;
    vault: string | null;
    categories: string | null;
  };
}


Deno.serve(withCors(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders() });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: "Missing authorization header" }),
        {
          status: 401,
          headers: { ...corsHeaders(), "Content-Type": "application/json" },
        }
      );
    }

    const { startDate, endDate, receiptHistoryStart }: PlRequest = await req.json();

    if (!startDate || !endDate) {
      return new Response(
        JSON.stringify({ error: "startDate and endDate are required" }),
        {
          status: 400,
          headers: { ...corsHeaders(), "Content-Type": "application/json" },
        }
      );
    }

    const receiptStart = receiptHistoryStart || DEFAULT_RECEIPT_HISTORY_START;

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const supabase = createClient(supabaseUrl, supabaseKey, {
      global: { headers: { Authorization: authHeader } },
    });

    const [dsrBundle, expenseResult, invoiceSumResult, vaultSumResult, categoryResult] =
      await Promise.all([
        fetchDsrBundle(supabase, startDate, endDate, receiptStart, DSR_SELECT_PL),
        supabase.rpc("expense_totals_by_category", { p_start: startDate, p_end: endDate }),
        supabase
          .from("invoices")
          .select("total_amount.sum()")
          .gte("invoice_date", startDate)
          .lte("invoice_date", endDate)
          .maybeSingle(),
        supabase
          .from("invoice_documents")
          .select("amount.sum()")
          .eq("category", "purchase")
          .gte("invoice_date", startDate)
          .lte("invoice_date", endDate)
          .gt("amount", 0)
          .maybeSingle(),
        supabase.from("expense_categories").select("name, label").order("sort_order").limit(LOOKUP_ROW_LIMIT),
      ]);

    const readAggregateSum = (data: unknown) => {
      const row = data && typeof data === "object" ? (data as Record<string, unknown>) : null;
      if (!row) return 0;
      for (const v of Object.values(row)) {
        const n = Number(v);
        if (Number.isFinite(n)) return n;
      }
      return 0;
    };

    const lubeSales = invoiceSumResult.error ? 0 : readAggregateSum(invoiceSumResult.data);
    const lubeCogs = vaultSumResult.error ? 0 : readAggregateSum(vaultSumResult.data);

    const response: PlResponse = {
      dsrRows: dsrBundle.dsrRows ?? [],
      receiptRows: dsrBundle.receiptRows ?? [],
      expenseRows: Array.isArray(expenseResult.data) ? expenseResult.data : [],
      expenseCategories: categoryResult.error ? [] : categoryResult.data,
      lubeSales,
      lubeCogs,
      errors: {
        dsr: dsrBundle.error,
        expense: expenseResult.error?.message ?? null,
        lube: invoiceSumResult.error?.message ?? null,
        vault: vaultSumResult.error?.message ?? null,
        categories: categoryResult.error?.message ?? null,
      },
    };

    return new Response(JSON.stringify(response), {
      headers: { ...corsHeaders(), "Content-Type": "application/json" },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { ...corsHeaders(), "Content-Type": "application/json" },
    });
  }
}));
