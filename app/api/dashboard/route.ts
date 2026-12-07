import { NextResponse } from 'next/server';
import { dashboardView, loadDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET() {
  const db = await loadDb();
  return NextResponse.json(dashboardView(db));
}
