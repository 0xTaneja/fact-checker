export function authorized(req: Request): boolean {
  const password = process.env.ACCESS_PASSWORD;
  return !password || req.headers.get("x-access-password") === password;
}

export const privateHeaders = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" };
