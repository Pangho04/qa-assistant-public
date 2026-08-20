export function requestIp(request: Request): string {
  const forwarded = request.headers.get('CF-Connecting-IP') || '';
  const fallback = request.headers.get('X-Forwarded-For') || '';

  return (forwarded || fallback.split(',')[0] || 'unknown').trim() || 'unknown';
}
