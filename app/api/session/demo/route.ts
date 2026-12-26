import { NextResponse, type NextRequest } from "next/server.js";
import { demoSessionFor, sessionCookie } from "@/lib/auth.ts";
import { demoAllowed } from "@/lib/demo/access.ts";

export const runtime = "nodejs";

/**
 * Anyone can take a demo session while the database holds only seeded,
 * invented records. It can write nothing (#233), and it closes by itself once
 * anything real is stored (#311).
 */
export async function GET() {
  return NextResponse.json({ open: await demoAllowed() });
}

export async function POST(request: NextRequest) {
  if (!(await demoAllowed())) {
    return NextResponse.json({ error: "The demo is closed." }, { status: 403 });
  }
  const token = await demoSessionFor(request.cookies.get(sessionCookie.name)?.value);
  if (!token) return NextResponse.json({ error: "You are already signed in." }, { status: 409 });

  const response = NextResponse.json({ ok: true });
  response.cookies.set(sessionCookie.name, token, {
    ...sessionCookie.options,
    maxAge: sessionCookie.maxAge,
  });
  return response;
}
