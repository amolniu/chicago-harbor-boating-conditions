// Afternoon history for one harbor: compact per-day summaries the browser re-rates
// with the user's own boat + skill (lib/history.ts). Served separately from the main
// detail bundle because history moves once a day, not once per poll.

import { getHarbor } from "@/lib/harbors";
import { historyEnabled } from "@/db";
import { getAfternoonHistory } from "@/db/history";
import { DEFAULT_TZ_FALLBACK } from "@/lib/history";

// Let Firebase Hosting's CDN answer repeat views for 30 minutes. This is a dynamic route handler
// (no generateStaticParams), so Next sends no Cache-Control of its own and Hosting defaults to
// `private`: every view reached the function and Neon. (An `export const revalidate` here has
// no runtime effect, which is why this is an explicit header.) Safe to share: the payload is the
// same for everyone — the browser re-rates it per boat and skill — and reads no cookies. Cost:
// today's afternoon, and `today` around local midnight, can lag by up to 30 minutes.
const SHARED_CACHE = "public, max-age=300, s-maxage=1800";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const harbor = getHarbor(id);
  if (!harbor) return new Response("Unknown harbor", { status: 404 });

  if (!historyEnabled()) {
    return Response.json({ enabled: false, days: [], today: null });
  }

  const days = (await getAfternoonHistory(harbor)) ?? [];
  // "Today" in the harbor's own timezone, so the streak window and the percentile
  // agree with what the person standing at that harbor calls today.
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: harbor.timezone ?? DEFAULT_TZ_FALLBACK,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

  // Don't pin an empty answer: a harbor with no afternoon rows yet (newly added) should show its
  // first day without a 30-minute lag. (A failed query throws, so it is an uncached 500.)
  const headers = days.length ? { "Cache-Control": SHARED_CACHE } : undefined;
  return Response.json({ enabled: true, days, today }, { headers });
}
