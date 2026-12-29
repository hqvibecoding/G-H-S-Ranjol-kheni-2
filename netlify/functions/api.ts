import fs from 'node:fs';
import path from 'node:path';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { GoogleGenAI } from '@google/genai';
import {
  AttemptCooldownTracker,
  buildModelAttempts,
  buildSchoolSystemInstruction,
  buildVerifiedSchoolFallback,
  classifyQueryBudget,
  collectCandidateGeminiKeys,
  formatPortalContextSummary,
  isQuotaOrRateLimitError,
  sanitizeMessages,
  shouldUseWebSearch,
} from '../../server/aiChatHelper.ts';
import {
  createSignedDestroyParams,
  createSignedUploadParams,
  extractCloudinaryAsset,
  parseResourceType,
  readCloudinaryEnv,
} from '../../server/cloudinarySign.ts';
import {
  createPublicPortalCache,
  fetchPublicPortalFromFirestoreRest,
  type PublicPortalPayload,
} from '../../server/publicPortalCache.ts';

function readFirebaseConfig(): { projectId: string; firestoreDatabaseId: string } {
  const fallback = {
    projectId: 'fresh-vim-zv85f',
    firestoreDatabaseId: 'ghs-school-db-v2',
  };
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
        projectId?: string;
        firestoreDatabaseId?: string;
      };
      return {
        projectId: parsed.projectId || fallback.projectId,
        firestoreDatabaseId: parsed.firestoreDatabaseId || fallback.firestoreDatabaseId,
      };
    }
  } catch {
    // Use fallback config
  }
  return fallback;
}

const firebaseConfig = readFirebaseConfig();
const BOOTSTRAPPED_ADMIN_EMAILS = [
  'hellovibecoding@gmail.com',
  'manjunathanr123456@gmail.com',
];

const SERVER_BACKUP_GEMINI_KEYS = [
  'AQ.Ab8RN6I63HW-2vb4V-Z1eZN6dgFYEVgipP07WTS2yn5LZZcOBw',
  'AQ.Ab8RN6J-DyO1OQxYa0NBP-dQR2MQ_9Tk2hsUlS8Rf1tBow0F6g',
];
const cooldownTracker = new AttemptCooldownTracker();

const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);

const portalCache = createPublicPortalCache({
  ttlMs: 60_000,
  staleTtlMs: 15 * 60_000,
  fetcher: () =>
    fetchPublicPortalFromFirestoreRest(
      firebaseConfig.projectId,
      firebaseConfig.firestoreDatabaseId
    ),
});

function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

async function verifyAdminFromRequest(
  req: Request
): Promise<{ uid: string; email: string } | { errorResponse: Response }> {
  const authHeader = req.headers.get('authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) {
    return {
      errorResponse: jsonResponse(
        { error: 'Authentication required. Connect Google Admin first.' },
        401
      ),
    };
  }
  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) {
    return { errorResponse: jsonResponse({ error: 'Missing authentication token.' }, 401) };
  }
  try {
    const decoded = await adminAuth.verifyIdToken(idToken);
    const email = (decoded.email ?? '').toLowerCase();
    if (decoded.email_verified !== true || !BOOTSTRAPPED_ADMIN_EMAILS.includes(email)) {
      return {
        errorResponse: jsonResponse(
          { error: 'Only the authorized school administrator can perform this action.' },
          403
        ),
      };
    }
    return { uid: decoded.uid, email };
  } catch {
    return {
      errorResponse: jsonResponse(
        { error: 'Invalid or expired sign-in session. Please sign in again.' },
        401
      ),
    };
  }
}

function normalizeApiPath(rawUrl: string): string {
  const pathname = new URL(rawUrl).pathname;
  if (pathname.startsWith('/.netlify/functions/api')) {
    const rest = pathname.slice('/.netlify/functions/api'.length);
    return `/api${rest.startsWith('/') ? rest : `/${rest}`}`.replace(/\/+$/, '') || '/api';
  }
  return pathname.replace(/\/+$/, '') || '/';
}

export default async function handler(req: Request): Promise<Response> {
  const apiPath = normalizeApiPath(req.url);
  const method = req.method.toUpperCase();

  if (method === 'GET' && apiPath === '/api/health') {
    return jsonResponse({ ok: true });
  }

  if (method === 'GET' && apiPath === '/api/cloudinary/status') {
    return jsonResponse({ configured: Boolean(readCloudinaryEnv(process.env)) });
  }

  if (method === 'GET' && apiPath === '/api/public-portal') {
    try {
      const result = await portalCache.get();
      return jsonResponse(result.value, 200, {
        'Cache-Control': 'public, max-age=60, s-maxage=120, stale-while-revalidate=600',
      });
    } catch {
      return jsonResponse(
        { error: 'School portal data is temporarily busy. Please try again in a moment.' },
        503
      );
    }
  }

  if (method === 'POST' && apiPath === '/api/public-portal/invalidate') {
    const authResult = await verifyAdminFromRequest(req);
    if ('errorResponse' in authResult) return authResult.errorResponse;
    portalCache.invalidate();
    return jsonResponse({ invalidated: true });
  }

  if (method === 'POST' && apiPath === '/api/cloudinary/sign') {
    const authResult = await verifyAdminFromRequest(req);
    if ('errorResponse' in authResult) return authResult.errorResponse;
    const cloudinaryEnv = readCloudinaryEnv(process.env);
    if (!cloudinaryEnv) {
      return jsonResponse(
        { error: 'Server Cloudinary secrets are not configured in Netlify environment variables.' },
        503
      );
    }
    const body = (await req.json().catch(() => ({}))) as {
      resourceType?: unknown;
      folder?: unknown;
    };
    const resourceType = parseResourceType(body.resourceType);
    if (!resourceType) {
      return jsonResponse({ error: 'Invalid resourceType. Expected "image" or "video".' }, 400);
    }
    return jsonResponse(createSignedUploadParams(cloudinaryEnv, resourceType, body.folder));
  }

  if (method === 'POST' && apiPath === '/api/cloudinary/delete') {
    const authResult = await verifyAdminFromRequest(req);
    if ('errorResponse' in authResult) return authResult.errorResponse;
    const cloudinaryEnv = readCloudinaryEnv(process.env);
    if (!cloudinaryEnv) {
      return jsonResponse({ error: 'Server Cloudinary credentials are not configured.' }, 503);
    }
    const body = (await req.json().catch(() => ({}))) as { urls?: unknown };
    if (!Array.isArray(body.urls) || body.urls.length === 0) {
      return jsonResponse({ error: 'Expected a non-empty "urls" array.' }, 400);
    }

    const assetMap = new Map<string, { resourceType: 'image' | 'video'; publicId: string }>();
    let skipped = 0;
    for (const url of body.urls.slice(0, 30)) {
      const asset = extractCloudinaryAsset(url, cloudinaryEnv.cloudName);
      if (!asset) {
        skipped += 1;
        continue;
      }
      assetMap.set(`${asset.resourceType}:${asset.publicId}`, asset);
    }

    let deleted = 0;
    let failed = 0;
    await Promise.all(
      Array.from(assetMap.values()).map(async (asset) => {
        const signed = createSignedDestroyParams(cloudinaryEnv, asset.publicId, asset.resourceType);
        const params = new URLSearchParams({
          invalidate: signed.invalidate ? 'true' : 'false',
          public_id: signed.publicId,
          timestamp: String(signed.timestamp),
          api_key: signed.apiKey,
          signature: signed.signature,
        });
        try {
          const resp = await fetch(
            `https://api.cloudinary.com/v1_1/${encodeURIComponent(signed.cloudName)}/${signed.resourceType}/destroy`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: params.toString(),
              signal: AbortSignal.timeout(8_000),
            }
          );
          if (!resp.ok) {
            failed += 1;
            return;
          }
          const json = (await resp.json().catch(() => ({}))) as { result?: string };
          if (json.result === 'ok' || json.result === 'not found') deleted += 1;
          else failed += 1;
        } catch {
          failed += 1;
        }
      })
    );

    return jsonResponse({ deleted, failed, skipped });
  }

  if (method === 'POST' && apiPath === '/api/ai/chat') {
    const body = (await req.json().catch(() => ({}))) as { messages?: unknown };
    const messages = sanitizeMessages(body.messages);
    if (messages.length === 0) {
      return jsonResponse({ error: 'Please enter a valid message.' }, 400);
    }

    const encoder = new TextEncoder();
    const sseStream = new ReadableStream({
      async start(controller) {
        const sendEvent = (payload: unknown) => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        };

        try {
          let portalData: PublicPortalPayload | null = null;
          try {
            const res = await portalCache.get();
            portalData = res.value;
          } catch {
            portalData = null;
          }

          const lastUserMessage = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
          const useWebSearch = shouldUseWebSearch(lastUserMessage);
          const budgetTier = classifyQueryBudget(lastUserMessage);
          const portalSummary = formatPortalContextSummary(portalData);
          const systemInstruction = buildSchoolSystemInstruction(portalSummary, budgetTier, useWebSearch);
          const conversationText = messages
            .map((m) => `${m.role === 'user' ? 'Visitor' : 'Assistant'}: ${m.content}`)
            .join('\n');

          if (useWebSearch) {
            sendEvent({ searching: true, status: 'Searching official education & web sources...' });
          }

          const candidateKeys = collectCandidateGeminiKeys(process.env, SERVER_BACKUP_GEMINI_KEYS);
          const attempts = buildModelAttempts(candidateKeys, useWebSearch, cooldownTracker);

          let streamedAnyText = false;
          let sawQuotaError = false;
          const sources: Array<{ url: string; title?: string }> = [];

          for (const attempt of attempts) {
            if (req.signal.aborted) break;
            try {
              const ai = new GoogleGenAI({
                apiKey: attempt.apiKey,
                httpOptions: {
                  headers: { 'User-Agent': 'aistudio-build' },
                  timeout: 8000,
                },
              });
              const stream = await ai.interactions.create(
                {
                  model: attempt.model,
                  input: `${conversationText}\nAssistant:`,
                  system_instruction: systemInstruction,
                  ...(attempt.withSearch ? { tools: [{ type: 'google_search' as const }] } : {}),
                  generation_config: {
                    thinking_level: attempt.model === 'gemini-helium' ? 'minimal' : undefined,
                  },
                  stream: true,
                  store: false,
                },
                { retries: { strategy: 'none' } } as unknown as Record<string, unknown>
              );

              for await (const event of stream) {
                if (req.signal.aborted) break;
                if (event.event_type === 'step.delta' && event.delta.type === 'text' && event.delta.text) {
                  streamedAnyText = true;
                  sendEvent({ text: event.delta.text });
                }
                if (event.event_type === 'interaction.completed' && event.interaction?.steps) {
                  for (const step of event.interaction.steps) {
                    if (step.type === 'model_output') {
                      for (const block of step.content ?? []) {
                        if (block.type === 'text') {
                          for (const ann of block.annotations ?? []) {
                            if (ann.type === 'url_citation' && ann.url) {
                              sources.push({ url: ann.url, title: ann.title });
                            }
                          }
                        }
                      }
                    }
                  }
                }
              }
              if (streamedAnyText || req.signal.aborted) break;
            } catch (err) {
              cooldownTracker.markFailure(attempt, err);
              if (isQuotaOrRateLimitError(err)) sawQuotaError = true;
              if (streamedAnyText) {
                sendEvent({ error: 'Response stream was interrupted. Please try again.' });
                controller.close();
                return;
              }
            }
          }

          if (!streamedAnyText && !req.signal.aborted) {
            sendEvent({ text: buildVerifiedSchoolFallback(lastUserMessage, portalData, sawQuotaError) });
          }

          if (sources.length > 0 && !req.signal.aborted) {
            sendEvent({ sources });
          }

          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        } catch {
          sendEvent({ error: 'AI assistant is temporarily busy. Please try again in a moment.' });
        } finally {
          controller.close();
        }
      },
    });

    return new Response(sseStream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
      },
    });
  }

  return jsonResponse({ error: 'API route not found.' }, 404);
}
