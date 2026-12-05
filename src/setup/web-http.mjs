// The setup-mode HTTP surface: the same local page, serving the first-run screen instead
// of a workspace, because setup has not finished. Real turns are refused with the same
// typed reasons the terminal prints, the flow is driven one answer at a time through the
// shared flow controller, and the route step writes through the same config writer. The
// page never takes a key.
import { localOrigin, readBody, serveAsset } from '../http.mjs';
import { BloomError } from '../errors.mjs';

function json(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

/**
 * @param {{ controller: any, readiness: () => any }} setup
 */
export function createSetupHandler({ controller, readiness }) {
  return async (request, response) => {
    response.setHeader('cache-control', 'no-store');
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('referrer-policy', 'no-referrer');
    response.setHeader('content-security-policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'");
    try {
      const origin = localOrigin(request, response);
      const url = new URL(request.url, origin);
      const { pathname } = url;
      const method = request.method;
      if (method === 'GET' && serveAsset(response, pathname)) return;
      if (method === 'GET' && pathname === '/api/info') {
        return json(response, 200, { setup: 'incomplete', readiness: readiness() });
      }
      if (method === 'GET' && pathname === '/api/setup') {
        // Any load of the page: the first batch on a fresh flow, or the conversation so
        // far on a reload, so refreshing mid-flow loses nothing.
        return json(response, 200, { ...controller.page(), readiness: readiness() });
      }
      if (method === 'GET' && pathname === '/api/setup/readiness') {
        return json(response, 200, readiness());
      }
      if (method === 'POST' && pathname === '/api/setup/answer') {
        const body = await readBody(request);
        if (typeof body.line !== 'string' && body.line !== null) {
          throw new BloomError('SETUP_INPUT_INVALID', 'Send one line of input.', 422);
        }
        return json(response, 200, await controller.answer(body.line));
      }
      if (method === 'POST' && pathname === '/api/setup/route') {
        const body = await readBody(request);
        if (typeof body.kind !== 'string' || !body.fields || typeof body.fields !== 'object') {
          throw new BloomError('SETUP_INPUT_INVALID', 'Send the route kind and its fields.', 422);
        }
        return json(response, 200, controller.applyRoute(body));
      }
      // Everything a real workspace serves is refused with the typed reasons, exactly as
      // the terminal does, until setup is complete.
      throw new BloomError('SETUP_INCOMPLETE',
        'Setup is not complete, so the web workspace runs no model turns:\n' +
        readiness().reasons.map((reason) => `- ${reason.code}: ${reason.detail}`).join('\n') +
        '\nFinish the first-run screen on this page.', 409);
    } catch (error) {
      if (response.headersSent) return response.end();
      if (error instanceof BloomError) return json(response, error.status, { code: error.code, message: error.message });
      return json(response, 500, { code: 'REQUEST_FAILED', message: 'Bloom could not complete the request.' });
    }
  };
}
