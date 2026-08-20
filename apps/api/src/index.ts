import { runAi, aiOutputMaxLength, aiMaxTokens } from './features/summarize';
import { type Env } from './shared/env';
import { errorJson } from './shared/http/responses';
import { routeRequest } from './app/router';
import { corsHeaders, isOriginAllowed } from './app/middleware/cors';
import { scheduled } from './scheduled';

export type { Env };
export { runAi, aiOutputMaxLength, aiMaxTokens };

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const headers = corsHeaders(request, env);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers });
    }

    if (!isOriginAllowed(request, env)) {
      return errorJson('unauthorized', 403, headers, '허용되지 않은 origin입니다.');
    }

    try {
      return await routeRequest(request, env, headers);
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[qa-assistant] unhandled request error', {
        message: error instanceof Error ? error.message : String(error),
        name: error instanceof Error ? error.name : typeof error,
        stack: error instanceof Error ? error.stack : undefined,
      });

      return errorJson(
        'server_error',
        500,
        headers,
        error instanceof Error ? error.message : '서버 오류',
      );
    }
  },
  scheduled,
} satisfies ExportedHandler<Env>;
