/**
 * Test only. scripts/pages-preview.mjs --fake-ai copies this into a temporary folder as functions/api/_middleware.ts,
 * so it runs in front of the real function. It is never part of dist/ or of functions/ in this repository.
 */
interface Context {
  request: Request;
  env: { AI?: unknown };
  next(request?: Request): Promise<Response>;
}
const answer = (origin: string | null, dest: string | null, more = {}) => ({
  response: { origin, dest, weekday: null, month: null, window: null, hour: null, carrier: null, ...more },
});

async function run(_model: string, { messages }: { messages: { content: string }[] }) {
  const text = messages.at(-1)!.content.toLowerCase();
  if (text.includes("slowly")) return new Promise(() => setTimeout(() => {}, 10_000));
  if (text.includes("broken")) throw new Error("daily limit reached");
  if (text.includes("nonsense")) return { response: "I would love to help!" };
  if (text.includes("atlantis")) return answer("Atlantis", "Austin");
  // A real model did this: details nobody mentioned.
  const invented = { weekday: 1, month: 12, window: "early_morning", hour: 6, carrier: "DL" };
  if (text.includes("mile high city")) return answer("Denver", "New York", invented);
  if (text.includes("beantown")) return answer("Boston", "Chicago", invented);
  // The airline is only part of the place's name.
  if (text.includes("seatle")) return answer("Seattle", "Alaska", { carrier: "AS+HA" });
  if (text.includes("honolul ")) return answer("Honolulu", "American Samoa", { carrier: "AA" });
  if (text.includes("windy city")) return answer("Chicago", "Austin", { weekday: 5 });
  return answer(null, null);
}

export async function onRequest({ request, env, next }: Context) {
  env.AI = { run };
  // Lets each test be its own visitor.
  const visitor = request.headers.get("X-Test-Visitor");
  if (!visitor) return next();
  const headers = new Headers(request.headers);
  headers.set("CF-Connecting-IP", visitor);
  return next(new Request(request, { headers }));
}
