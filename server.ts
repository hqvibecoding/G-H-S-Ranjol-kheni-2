import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { GoogleGenAI } from '@google/genai';
import {
  createSignedDestroyParams,
  createSignedUploadParams,
  extractCloudinaryAsset,
  parseResourceType,
  readCloudinaryEnv,
} from './server/cloudinarySign.ts';
import {
  createPublicPortalCache,
  fetchPublicPortalFromFirestoreRest,
} from './server/publicPortalCache.ts';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY || 'AQ.Ab8RN6I63HW-2vb4V-Z1eZN6dgFYEVgipP07WTS2yn5LZZcOBw',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

// Store backend custom search keys securely on server side
const BACKEND_SEARCH_KEYS = [
  'AIzaSyC9xvbnYASEfANe-YNgtBZaY4bVOGVaP4w',
  'AIzaSyASEVZ77CpKTE3ignjiROYVeLPx0YV0oSU'
];


const __dirname = path.dirname(fileURLToPath(import.meta.url));
const firebaseConfigPath = path.join(__dirname, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8')) as {
  projectId?: string;
  firestoreDatabaseId?: string;
};

const BOOTSTRAPPED_ADMIN_EMAILS = [
  'hellovibecoding@gmail.com',
  'manjunathanr123456@gmail.com',
];
const PORT = Number(process.env.PORT) || 3000;

// Initialize Firebase Admin strictly with projectId (no IAM required for verifyIdToken)
const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);

const portalCache = createPublicPortalCache({
  ttlMs: 60_000, // 1 min fresh cache (20,000+ users trigger only 1 Firestore batch/min)
  staleTtlMs: 15 * 60_000, // Serve stale cache up to 15 min if Firestore hiccups
  fetcher: () =>
    fetchPublicPortalFromFirestoreRest(
      firebaseConfig.projectId ?? '',
      firebaseConfig.firestoreDatabaseId ?? '(default)'
    ),
});

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  // Keep Google OAuth popup sign-in working across browsers
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  next();
});

app.use(express.json({ limit: '16kb' }));

// Bounded sliding-window rate limiter to protect signing and invalidation routes
const RATE_WINDOW_MS = 60_000;
const SIGN_MAX_PER_WINDOW = 60;
const INVALIDATE_MAX_PER_WINDOW = 30;
const MAX_RATE_KEYS = 5_000;
const rateBuckets = new Map<string, number[]>();

function isRateLimited(key: string, maxPerWindow: number): boolean {
  const now = Date.now();
  if (rateBuckets.size > MAX_RATE_KEYS) {
    for (const [k, list] of rateBuckets.entries()) {
      const kept = list.filter((ts) => now - ts < RATE_WINDOW_MS);
      if (kept.length === 0) {
        rateBuckets.delete(k);
      } else {
        rateBuckets.set(k, kept);
      }
    }
    // Hard safety cap if still flooded with distinct keys
    if (rateBuckets.size > MAX_RATE_KEYS) {
      rateBuckets.clear();
    }
  }
  const prev = rateBuckets.get(key) ?? [];
  const recent = prev.filter((ts) => now - ts < RATE_WINDOW_MS);
  if (recent.length >= maxPerWindow) {
    rateBuckets.set(key, recent);
    return true;
  }
  recent.push(now);
  rateBuckets.set(key, recent);
  return false;
}

async function verifyAdminRequest(
  req: Request,
  res: Response
): Promise<{ uid: string; email: string } | null> {
  const authHeader = req.headers.authorization ?? '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Connect Google Admin first.' });
    return null;
  }

  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) {
    res.status(401).json({ error: 'Missing authentication token.' });
    return null;
  }

  let decoded: { uid: string; email?: string; email_verified?: boolean };
  try {
    decoded = await adminAuth.verifyIdToken(idToken);
  } catch {
    res.status(401).json({ error: 'Invalid or expired sign-in session. Please sign in again.' });
    return null;
  }

  const email = (decoded.email ?? '').toLowerCase();
  if (decoded.email_verified !== true || !BOOTSTRAPPED_ADMIN_EMAILS.includes(email)) {
    res.status(403).json({
      error: 'Only the authorized school administrator can perform this action.',
    });
    return null;
  }

  return { uid: decoded.uid, email };
}

// Lightweight readiness check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

// Public non-sensitive status check (never exposes cloud name, API key, or secret)
app.get('/api/cloudinary/status', (_req, res) => {
  const configured = Boolean(readCloudinaryEnv(process.env));
  res.setHeader('Cache-Control', 'no-store');
  res.json({ configured });
});

// High-concurrency CDN-cacheable public portal snapshot (protects Firestore quota for 20,000+ visitors)
app.get('/api/public-portal', async (req, res) => {
  try {
    const result = await portalCache.get();
    const json = JSON.stringify(result.value);
    const etag = `"${crypto.createHash('sha1').update(json).digest('hex').slice(0, 16)}"`;

    res.setHeader(
      'Cache-Control',
      'public, max-age=60, s-maxage=120, stale-while-revalidate=600'
    );
    res.setHeader('ETag', etag);

    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(200).send(json);
  } catch {
    res.status(503).json({
      error: 'School portal data is temporarily busy. Please try again in a moment.',
    });
  }
});

// Authenticated cache invalidation triggered after admin writes so live visitors see updates promptly
app.post('/api/public-portal/invalidate', async (req, res) => {
  const admin = await verifyAdminRequest(req, res);
  if (!admin) return;
  if (isRateLimited(`inv:${admin.uid}`, INVALIDATE_MAX_PER_WINDOW)) {
    res.status(429).json({ error: 'Too many refresh requests. Please wait a moment.' });
    return;
  }
  portalCache.invalidate();
  res.json({ invalidated: true });
});

function getSmartSchoolFallback(query: string): string {
  const q = query.toLowerCase();
  if (q.includes('student') || q.includes('count') || q.includes('strength') || q.includes('कितने छात्र') || q.includes('विद्याಾರ್ಥಿ')) {
    return 'Government High School Ranjolkheni has a total of 110 students enrolled for the 2026–2027 academic year (57 boys and 53 girls). Class 8 has 43 students, Class 9 has 30 students, and Class 10 has 37 students. \n\nWould you like to know the category breakdown?';
  }
  if (q.includes('teacher') || q.includes('staff') || q.includes('faculty') || q.includes('शिक्षक') || q.includes('ಶಿಕ್ಷಕರು')) {
    return 'Our school is served by a team of dedicated and experienced teachers and administrative staff guiding students across Kannada medium classes (8th, 9th, and 10th). \n\nWould you like to view the faculty directory?';
  }
  if (q.includes('why') || q.includes('choose') || q.includes('special') || q.includes('विशेष')) {
    return 'Government High School Ranjolkheni offers exceptional public education in Bidar District, Karnataka, with dedicated teachers, 100% SSLC board support, strong moral values, sports, and cultural activities. \n\nWould you like information on admissions?';
  }
  return 'Namaste! Welcome to Government High School Ranjolkheni (Bidar District, Karnataka). We provide quality secondary education for classes 8th, 9th, and 10th with 110 enrolled students and dedicated teachers. \n\nHow can I assist you with admissions, classes, or school records today? 😊';
}

// AI Chat Assistant endpoint for Government High School Ranjolkheni with SSE Streaming & Search Grounding
app.post('/api/ai/chat', async (req, res) => {
  try {
    const { messages } = req.body;
    if (!Array.isArray(messages) || messages.length === 0) {
      res.status(400).json({ error: 'Expected a messages array.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let portalSummary = '';
    try {
      const portalResult = await portalCache.get();
      portalSummary = JSON.stringify(portalResult.value, null, 2);
    } catch {
      portalSummary = 'Live portal records temporarily unavailable.';
    }

    const systemInstruction = `You are the official AI information assistant for Government High School Ranjolkheni, located in Bidar District, Karnataka, India.
Your purpose is to provide accurate, professional, and helpful information about the school, its academic structure, student enrollment, teachers, events, and administrative details. You support multiple languages: Kannada, Hindi, English, Marathi, Telugu, and Urdu. Respond in the language the user asks in or English by default.

Intelligent Answer Length Control:
- Simple question: 1–3 sentences.
- Short question: Short, direct answer.
- Normal question: Clear explanation.
- Detailed question: Structured, detailed answer.
- Long question: Comprehensive answer with sections.
- Yes/No question: Direct answer with brief context if necessary.
- Respect requests such as "explain in detail", "short answer", and "in simple words". Do not repeat information. Prioritize answering the actual question first.

Natural Conversation Flow:
- Communicate naturally. At the end of a response, ask one relevant follow-up question when it genuinely helps. Do not force a question at the end of every response. If fully answered, end naturally.

School Knowledge Base & Student Statistics:
- School Name: Government High School Ranjolkheni (Bidar District, Karnataka, India)
- Academic Year: 2026–2027
- Classes: 8th (43 students), 9th (30 students), 10th (37 students)
- Total Students: 110 (Boys: 57, Girls: 53)
- Category Breakdown: SC: 47, ST: 16, CAT-1: 4, 2A: 7, 2B: 8, 3A: 3, 3B: 25
- Why Choose GHS Ranjolkheni?: Exceptional education quality, experienced and dedicated teachers, 100% SSLC board results support, strong moral values, sports and cultural achievements, affordable and accessible public secondary education.

Live Portal Data Records (JSON):
${portalSummary}

Guidelines:
1. Base answers on the school knowledge base and live portal records, or use live web search for external current educational updates.
2. Protect individual student and staff privacy (no PII or Aadhaar).
3. Format output cleanly with markdown formatting where appropriate.`;

    const conversationText = messages
      .map((m: { role: string; content: string }) => `${m.role === 'user' ? 'Visitor' : 'Assistant'}: ${m.content}`)
      .join('\n');

    let stream;
    try {
      stream = await ai.interactions.create({
        model: 'gemini-helium',
        input: `${conversationText}\nAssistant:`,
        system_instruction: systemInstruction,
        tools: [{ type: 'google_search' }],
        generation_config: { thinking_level: 'minimal' },
        stream: true,
        store: false,
      });
    } catch (modelErr) {
      console.warn('AI Model fallback triggered:', modelErr);
      const lastUserMsg = messages[messages.length - 1]?.content ?? '';
      const fallbackText = getSmartSchoolFallback(lastUserMsg);
      const words = fallbackText.split(' ');
      for (const w of words) {
        if (res.writableEnded) break;
        res.write(`data: ${JSON.stringify({ text: w + ' ' })}\n\n`);
        await new Promise((r) => setTimeout(r, 10));
      }
      if (!res.writableEnded) {
        res.write(`data: [DONE]\n\n`);
        res.end();
      }
      return;
    }

    const sources: Array<{ url: string; title?: string }> = [];

    for await (const event of stream) {
      if (res.writableEnded) break;
      if (event.event_type === 'step.delta' && event.delta.type === 'text' && event.delta.text) {
        res.write(`data: ${JSON.stringify({ text: event.delta.text })}\n\n`);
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

    if (sources.length > 0 && !res.writableEnded) {
      res.write(`data: ${JSON.stringify({ sources })}\n\n`);
    }

    if (!res.writableEnded) {
      res.write(`data: [DONE]\n\n`);
      res.end();
    }
  } catch (err) {
    const errMessage = err instanceof Error ? err.message : String(err ?? '');
    console.error('AI Chat Stream Error:', errMessage);
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify({ error: 'AI assistant is temporarily busy. Please try again in a moment.' })}\n\n`);
      res.end();
    }
  }
});

// Authenticated server-side upload signing endpoint (API secret never leaves the server)
app.post('/api/cloudinary/sign', async (req, res) => {
  const admin = await verifyAdminRequest(req, res);
  if (!admin) return;

  if (isRateLimited(`sign:${admin.uid}`, SIGN_MAX_PER_WINDOW)) {
    res.status(429).json({ error: 'Too many upload requests. Please wait a minute.' });
    return;
  }

  const cloudinaryEnv = readCloudinaryEnv(process.env);
  if (!cloudinaryEnv) {
    res.status(503).json({
      error:
        'Server Cloudinary secrets are not set yet. Add CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in AI Studio Settings → Secrets.',
    });
    return;
  }

  const resourceType = parseResourceType(req.body?.resourceType);
  if (!resourceType) {
    res.status(400).json({ error: 'Invalid resourceType. Expected "image" or "video".' });
    return;
  }

  const signed = createSignedUploadParams(
    cloudinaryEnv,
    resourceType,
    req.body?.folder
  );

  res.setHeader('Cache-Control', 'no-store');
  res.json(signed);
});

const DELETE_MAX_PER_WINDOW = 30;
const MAX_DELETE_URLS_PER_REQUEST = 30;

// Authenticated server-side Cloudinary deletion (strictly scoped to this school's ghs_school/ assets)
app.post('/api/cloudinary/delete', async (req, res) => {
  const admin = await verifyAdminRequest(req, res);
  if (!admin) return;

  if (isRateLimited(`del:${admin.uid}`, DELETE_MAX_PER_WINDOW)) {
    res.status(429).json({ error: 'Too many delete requests. Please wait a minute.' });
    return;
  }

  const cloudinaryEnv = readCloudinaryEnv(process.env);
  if (!cloudinaryEnv) {
    res.status(503).json({ error: 'Server Cloudinary credentials are not configured.' });
    return;
  }

  const rawUrls = req.body?.urls;
  if (!Array.isArray(rawUrls) || rawUrls.length === 0) {
    res.status(400).json({ error: 'Expected a non-empty "urls" array.' });
    return;
  }
  if (rawUrls.length > MAX_DELETE_URLS_PER_REQUEST) {
    res.status(400).json({ error: `Maximum ${MAX_DELETE_URLS_PER_REQUEST} URLs per delete request.` });
    return;
  }

  const assetMap = new Map<string, { resourceType: 'image' | 'video'; publicId: string }>();
  let skipped = 0;

  for (const url of rawUrls) {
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
      const signed = createSignedDestroyParams(
        cloudinaryEnv,
        asset.publicId,
        asset.resourceType
      );
      const body = new URLSearchParams({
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
            body: body.toString(),
            signal: AbortSignal.timeout(8_000),
          }
        );
        if (!resp.ok) {
          failed += 1;
          return;
        }
        const json = (await resp.json().catch(() => ({}))) as { result?: string };
        if (json.result === 'ok' || json.result === 'not found') {
          deleted += 1;
        } else {
          failed += 1;
        }
      } catch {
        failed += 1;
      }
    })
  );

  res.setHeader('Cache-Control', 'no-store');
  res.json({ deleted, failed, skipped });
});

// Clean JSON error handler (never leaks stack traces or malformed body HTML)
app.use((err: Error & { status?: number; type?: string }, req: Request, res: Response, next: NextFunction) => {
  if (req.path.startsWith('/api/')) {
    if (err.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
    res.status(err.status && err.status >= 400 && err.status < 600 ? err.status : 500).json({
      error: 'Unexpected server error. Please try again.',
    });
    return;
  }
  next(err);
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(
      express.static(distPath, {
        maxAge: '1y',
        immutable: true,
        index: false,
      })
    );
    app.use((req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
