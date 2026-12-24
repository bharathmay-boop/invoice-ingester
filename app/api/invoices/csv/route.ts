import { NextResponse, type NextRequest } from "next/server.js";
import { cookies } from "next/headers";
import { isValidSession, sessionCookie } from "@/lib/auth.ts";
import { isUuid, parseInvoiceFilter } from "@/lib/invoices/filter.ts";
import { toCsv } from "@/lib/invoices/csv.ts";
import { getInvoice, listInvoices, type InvoiceDetail } from "@/lib/invoices/queries.ts";

export const runtime = "nodejs";

/** ponytail: one query per invoice, capped. One owner's list; batch it if it ever grows past this. */
const MOST = 1000;

/** `?id=` for one invoice, otherwise whatever the list's filter shows. Reads only. */
export async function GET(request: NextRequest) {
  const jar = await cookies();
  if (!(await isValidSession(jar.get(sessionCookie.name)?.value))) {
    return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  }
  const params = request.nextUrl.searchParams;
  const id = params.get("id");
  if (id !== null && !isUuid(id)) return NextResponse.json({ error: "No such invoice." }, { status: 404 });

  const ids = id ? [id] : (await listInvoices(parseInvoiceFilter(Object.fromEntries(params)), MOST)).map((r) => r.id);
  if (ids.length > MOST) {
    return NextResponse.json({ error: `More than ${MOST} invoices. Narrow the dates and download in parts.` }, { status: 400 });
  }
  const invoices: InvoiceDetail[] = [];
  for (const each of ids) {
    const invoice = await getInvoice(each);
    if (invoice) invoices.push(invoice);
  }
  if (id && !invoices.length) return NextResponse.json({ error: "No such invoice." }, { status: 404 });

  return new NextResponse(toCsv(invoices), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      // Fixed name: nothing printed on a document goes into a header.
      "content-disposition": 'attachment; filename="invoices.csv"',
      "cache-control": "private, no-store",
    },
  });
}
