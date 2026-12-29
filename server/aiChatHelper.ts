import type { PublicPortalPayload } from './publicPortalCache.ts';

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export type QueryBudgetTier = 'short' | 'normal' | 'detailed' | 'long';

const WEB_SEARCH_PATTERNS = [
  /\b(latest|today|yesterday|news|current|update|updates|recent|circular|notification|gazette|announcement)\b/i,
  /\b(kseab|sslc\s*(date|timetable|time\s*table|schedule|result\s*date|hall\s*ticket|exam\s*date)|board\s*exam)\b/i,
  /\b(scholarship|vidyasiri|ssp|nsp|government\s*(rule|scheme|policy|order)|nep|education\s*department)\b/i,
  /\b(weather|temperature|prime\s*minister|chief\s*minister|election|holiday\s*list|2026\s*calendar)\b/i,
  /\b(search\s*(web|internet|online|google)|google\s*search|look\s*up|check\s*online)\b/i,
  /(ताजा|आज\s*का|समाचार|नया\s*नियम|परीक्षा\s*तिथि|टाइम\s*टेबल|छात्रवृत्ति|सरकारी\s*योजना)/,
  /(ಇಂದಿನ|ಹೊಸ\s*ಸುದ್ದಿ|ಸುತ್ತೋಲೆ|ಪರೀಕ್ಷಾ\s*ವೇಳಾಪಟ್ಟಿ|ವಿದ್ಯಾರ್ಥಿವೇತನ|ಸರ್ಕಾರಿ\s*ಆದೇಶ)/,
];

const PURE_LOCAL_SCHOOL_PATTERNS = [
  /^(hi|hello|hey|namaste|namaskara|good\s*(morning|afternoon|evening)|thanks|thank\s*you|ok|okay)[!.\s😊👋]*$/i,
  /\b(how\s*many\s*(students|boys|girls)|class\s*(8|9|10)|category|sc|st|cat-?1|2a|2b|3a|3b)\b/i,
  /\b(why\s*choose|about\s*(this|our|the)\s*school|principal|headmaster|head\s*master|clerk|peon)\b/i,
];

export function shouldUseWebSearch(query: string): boolean {
  const trimmed = query.trim();
  if (!trimmed) return false;

  if (PURE_LOCAL_SCHOOL_PATTERNS.some((re) => re.test(trimmed))) {
    // Still allow search if user explicitly asks for external/latest updates alongside
    return WEB_SEARCH_PATTERNS.some((re) => re.test(trimmed));
  }

  return WEB_SEARCH_PATTERNS.some((re) => re.test(trimmed));
}

export function classifyQueryBudget(query: string): QueryBudgetTier {
  const trimmed = query.trim();
  const lower = trimmed.toLowerCase();

  if (/\b(long|comprehensive|full\s*detail|elaborate|everything\s*about|complete\s*guide)\b/i.test(lower)) {
    return 'long';
  }
  if (/\b(detail|detailed|explain|step\s*by\s*step|comparison|table|sections)\b/i.test(lower)) {
    return 'detailed';
  }
  if (/\b(short\s*answer|brief|briefly|in\s*short|one\s*line|simple\s*words)\b/i.test(lower)) {
    return 'short';
  }

  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  if (
    wordCount <= 7 &&
    /^(how\s*many|who|when|where|what\s*is|is\s*there|do\s*you|can\s*i|total|hi|hello|namaste)/i.test(lower)
  ) {
    return 'short';
  }

  if (wordCount > 24) {
    return 'detailed';
  }

  return 'normal';
}

export function sanitizeMessages(rawMessages: unknown): ChatTurn[] {
  if (!Array.isArray(rawMessages)) return [];
  const cleaned: ChatTurn[] = [];
  for (const item of rawMessages) {
    if (!item || typeof item !== 'object') continue;
    const role = (item as { role?: unknown }).role;
    const content = (item as { content?: unknown }).content;
    if ((role === 'user' || role === 'assistant') && typeof content === 'string') {
      const trimmed = content.trim();
      if (!trimmed) continue;
      cleaned.push({
        role,
        content: trimmed.slice(0, 4000),
      });
    }
  }
  // Keep recent context window compact (last 12 turns max) to control token cost
  return cleaned.slice(-12);
}

export function isQuotaOrRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /\b429\b|RESOURCE_EXHAUSTED|exceeded your current quota|rate\s*limit|too many requests/i.test(msg);
}

export function isInvalidKeyOrAuthError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /\b401\b|\b403\b|API_KEY_INVALID|API key not valid|PERMISSION_DENIED|UNAUTHENTICATED/i.test(msg);
}

export function collectCandidateGeminiKeys(
  env: Record<string, string | undefined>,
  fallbackKeys: string[] = []
): string[] {
  const raw: string[] = [];
  if (env.GEMINI_API_KEY) raw.push(env.GEMINI_API_KEY);
  if (env.GEMINI_API_KEYS) {
    raw.push(...env.GEMINI_API_KEYS.split(',').map((s) => s.trim()));
  }
  if (env.GEMINI_BACKUP_API_KEY) raw.push(env.GEMINI_BACKUP_API_KEY);
  raw.push(...fallbackKeys);

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const key of raw) {
    const k = key.trim();
    if (!k || k === 'MY_GEMINI_API_KEY' || seen.has(k)) continue;
    seen.add(k);
    unique.push(k);
  }
  return unique;
}

export function formatPortalContextSummary(portalData: PublicPortalPayload | null): string {
  if (!portalData) {
    return 'Live portal records temporarily unavailable.';
  }

  const college = portalData.collegeInfo ?? {};
  const faculty = (portalData.faculty ?? []).map((f) => ({
    name: f.fullName,
    designation: f.designation || f.role || f.department,
    subject: f.subject,
    department: f.department,
    qualifications: f.qualifications || f.degreesAndCerts,
    experienceYears: f.experienceYears,
  }));
  const academicResults = (portalData.academicResults ?? []).slice(0, 10).map((r) => ({
    year: r.year,
    passPercentage: r.passPercentage,
    distinctionCount: r.distinctionCount,
    summary: r.summary,
  }));
  const events = (portalData.events ?? []).slice(0, 15).map((e) => ({
    title: e.title,
    date: e.eventDate,
    category: e.category,
    description: typeof e.description === 'string' ? e.description.slice(0, 220) : '',
  }));
  const sports = (portalData.sports ?? []).slice(0, 12).map((s) => ({
    title: s.title || s.sportName,
    achievement: s.achievement || s.award,
    year: s.year,
  }));
  const timeline = (portalData.timeline ?? []).slice(0, 10).map((t) => ({
    year: t.year || t.sortYear,
    title: t.title,
  }));

  return JSON.stringify({
    school: {
      name: college.name,
      tagline: college.tagline,
      est: college.establishedYear,
      about: typeof college.about === 'string' ? college.about.slice(0, 320) : undefined,
      address: college.address,
    },
    facultyCount: faculty.length,
    faculty,
    results: academicResults,
    events,
    sports,
    timeline,
  });
}

export function buildSchoolSystemInstruction(
  portalSummary: string,
  budgetTier: QueryBudgetTier,
  useWebSearch: boolean
): string {
  const lengthRule =
    budgetTier === 'short'
      ? 'Keep the answer very short and direct (1–3 sentences, under ~120 words). Do not pad with extra paragraphs.'
      : budgetTier === 'detailed'
        ? 'Provide a well-structured, detailed explanation using clear Markdown headings, bullet points, or tables.'
        : budgetTier === 'long'
          ? 'Provide a comprehensive, well-organized response with clear Markdown sections and tables where helpful.'
          : 'Provide a clear, focused explanation using clean Markdown formatting where appropriate.';

  return `You are the official AI information assistant for Government High School Ranjolkheni, located in Bidar District, Karnataka, India.
Academic Year: 2026–2027.

Language & Tone:
- ALWAYS reply strictly in the EXACT same language as the user's latest message (English -> 100% English, Hindi -> Hindi, Kannada -> Kannada, Marathi -> Marathi, Telugu -> Telugu, Urdu -> Urdu). Never mix Kannada/Hindi into an English answer unless asked.
- Use simple, respectful, welcoming, parent- and student-friendly language.
- Avoid repeating the same information. Prioritize answering the actual question first.

Intelligent Answer Length Control:
- ${lengthRule}
- Respect explicit user instructions like "short answer", "in simple words", or "explain in detail".

Natural Conversation Flow:
- Communicate naturally like a helpful school guide, not a rigid FAQ robot.
- Ask one relevant follow-up question at the end ONLY when it genuinely helps. Do not force a question after every response, and never repeatedly ask generic questions like "How can I help you?".

Verified School Knowledge Base (2026–2027):
- School Name: Government High School Ranjolkheni
- Location: Ranjolkheni, Tq & Dist. Bidar, Karnataka, India
- School Level: Secondary Education (Classes 8th, 9th, and 10th)
- Medium: Kannada | Type: Co-Educational | Shift: Day | Management: Department of Education, Govt. of Karnataka
- Student Enrollment (2026–2027): Total Students: 110 (Boys: 57, Girls: 53)
  - Class 8: 43 students
  - Class 9: 30 students
  - Class 10: 37 students (18 boys, 19 girls)
  - Pending Students: 0
- Category Breakdown: SC: 47, ST: 16, CAT-1: 4, 2A: 7, 2B: 8, 3A: 3, 3B: 25
- Why Choose GHS Ranjolkheni?: Dedicated and qualified teachers, strong SSLC board exam preparation and support, disciplined and caring co-educational environment, sports & cultural excellence, and accessible government secondary education.

Live School Portal Records (JSON):
${portalSummary}

Knowledge Priority, Privacy & Formatting Rules:
1. Always prioritize verified school records above over external sources for school-specific facts.
2. Never invent teacher names, qualifications, student numbers, results, or achievements. If a detail is not in the records, clearly say it is not available in current records and suggest contacting the school administration for official admission/exam enquiries.
3. Never disclose confidential PII (individual student records, Aadhaar numbers, private phone numbers, or restricted admin data).
4. Format answers with clean Markdown (**bold**, bullet lists, numbered steps, or Markdown tables for statistics).
5. ${
    useWebSearch
      ? 'Live web search is enabled for this query. Prioritize official Karnataka/KSEAB education sources, verify dates, and cite sources accurately.'
      : 'Answer directly from verified knowledge and school records without inventing external live claims.'
  }`;
}

export function buildVerifiedSchoolFallback(
  query: string,
  portalData: PublicPortalPayload | null,
  quotaExhausted: boolean
): string {
  const q = query.toLowerCase();
  const isHindi = /[\u0900-\u097F]/.test(query);
  const isKannada = /[\u0C80-\u0CFF]/.test(query);

  if (/^(hi|hello|hey|namaste|namaskara|good\s*(morning|afternoon|evening))/i.test(q.trim())) {
    if (isHindi) return 'नमस्ते! 😊 मैं गवर्नमेंट हाई स्कूल रंजोलखेणी का आधिकारिक सहायक हूँ। आप कक्षाओं, शिक्षकों या छात्रों की जानकारी पूछ सकते हैं।';
    if (isKannada) return 'ನಮಸ್ಕಾರ! 😊 ಸರ್ಕಾರಿ ಪ್ರೌಢಶಾಲೆ ರಂಜೋಳಖೇಣಿಯ ಸಹಾಯಕರಿಗೆ ಸ್ವಾಗತ. ತರಗತಿಗಳು, ಶಿಕ್ಷಕರು ಅಥವಾ ವಿದ್ಯಾರ್ಥಿಗಳ ಮಾಹಿತಿಯನ್ನು ಕೇಳಬಹುದು.';
    return 'Namaste! 😊 Welcome to Government High School Ranjolkheni. Feel free to ask about our classes, teachers, enrollment stats, or SSLC highlights.';
  }

  if (/teacher|faculty|staff|subject|headmaster|principal|clerk|peon|शिक्षक|ಶಿಕ್ಷಕ/.test(q)) {
    const faculty = portalData?.faculty ?? [];
    if (faculty.length > 0) {
      const rows = faculty
        .slice(0, 15)
        .map((f) => {
          const name = String(f.fullName ?? 'Staff Member');
          const subject = String(f.subject || f.department || 'General');
          const level = String(f.teachingLevel || '');
          return `| ${name} | ${subject} | ${level || 'Staff'} |`;
        })
        .join('\n');
      return `**Government High School Ranjolkheni — Faculty & Staff (${faculty.length} Members)**\n\n| Name | Subject / Role | Section |\n|---|---|---|\n${rows}\n\nWould you like details about any specific teacher or department?`;
    }
    return 'Government High School Ranjolkheni has a dedicated team of qualified teachers and support staff guiding students across Classes 8, 9, and 10 (Kannada Medium).';
  }

  if (/student|enrollment|boys|girls|class\s*(8|9|10)|category|sc|st|total|छात्र|ವಿದ್ಯಾರ್ಥಿ/.test(q)) {
    return `**School Enrollment — 2026–2027 (Verified Record)**\n\n| Metric | Count |\n|---|---|\n| **Total Students** | **110** |\n| Boys | 57 |\n| Girls | 53 |\n| Class 8 | 43 |\n| Class 9 | 30 |\n| Class 10 | 37 (18 Boys, 19 Girls) |\n\n**Category Breakdown:** SC: 47 · ST: 16 · CAT-1: 4 · 2A: 7 · 2B: 8 · 3A: 3 · 3B: 25\n\nWould you like to know about our faculty or SSLC results?`;
  }

  if (/result|sslc|pass|marks|exam|परिक्षा|ಫಲಿತಾಂಶ/.test(q)) {
    const results = portalData?.academicResults ?? [];
    if (results.length > 0) {
      const lines = results
        .slice(0, 5)
        .map((r) => `- **${String(r.year ?? 'Academic Year')}**: ${String(r.passPercentage ?? '')}% Pass Rate${r.distinctionCount ? ` (${String(r.distinctionCount)} Distinctions)` : ''}`)
        .join('\n');
      return `**SSLC Academic Results Highlights**\n\n${lines}\n\nFor official upcoming board exam schedules, please check the Karnataka SSLC (KSEAB) portal or contact the school office.`;
    }
  }

  if (/why|choose|special|about\s*school|admission|विशेष|ಶಾಲೆ/.test(q)) {
    return `**Government High School Ranjolkheni (Bidar District, Karnataka)**\n\n- **Classes & Medium:** Secondary Education (8th, 9th & 10th), Kannada Medium, Co-Educational Day School\n- **Management:** Department of Education, Government of Karnataka\n- **Enrollment (2026–2027):** 110 students mentored by experienced faculty\n- **Why Parents Choose Us:** Dedicated teachers, focused SSLC preparation, sports & cultural development, and accessible quality education.\n\nFor new admissions or transfer inquiries, please visit the school administration office during school hours.`;
  }

  if (quotaExhausted) {
    return '⚠️ **Live AI service is currently busy due to API rate/quota limits (429).**\n\nI can still help immediately with verified **Government High School Ranjolkheni** records—try asking about:\n- **Total Students & Class-wise Enrollment (2026–2027)**\n- **Teachers & Subjects Directory**\n- **SSLC Results & Why Choose Our School**';
  }

  return 'Namaste! Welcome to **Government High School Ranjolkheni** (Bidar District, Karnataka). We offer secondary education for **Classes 8, 9, and 10** (110 students enrolled in 2026–2027). Ask me about our student stats, teachers, SSLC highlights, or admissions!';
}

export interface ModelAttempt {
  apiKey: string;
  model: string;
  withSearch: boolean;
}

export class AttemptCooldownTracker {
  private readonly cooldowns = new Map<string, number>();
  private readonly latencies = new Map<string, number>();

  private keyFor(attempt: ModelAttempt): string {
    return `${attempt.apiKey}:${attempt.model}:${attempt.withSearch ? '1' : '0'}`;
  }

  isCoolingDown(attempt: ModelAttempt, now = Date.now()): boolean {
    const until = this.cooldowns.get(this.keyFor(attempt));
    if (!until) return false;
    if (now >= until) {
      this.cooldowns.delete(this.keyFor(attempt));
      return false;
    }
    return true;
  }

  recordSuccess(attempt: ModelAttempt, latencyMs: number): void {
    const k = this.keyFor(attempt);
    const prev = this.latencies.get(k);
    this.latencies.set(k, prev === undefined ? latencyMs : Math.round(prev * 0.6 + latencyMs * 0.4));
    this.cooldowns.delete(k);
  }

  getLatency(attempt: ModelAttempt): number {
    return this.latencies.get(this.keyFor(attempt)) ?? Number.MAX_SAFE_INTEGER;
  }

  markFailure(attempt: ModelAttempt, err: unknown, now = Date.now()): void {
    const ttlMs = isInvalidKeyOrAuthError(err)
      ? 60 * 60_000
      : isQuotaOrRateLimitError(err)
        ? 5 * 60_000
        : 2 * 60_000;
    this.cooldowns.set(this.keyFor(attempt), now + ttlMs);
  }
}

export function buildModelAttempts(
  candidateKeys: string[],
  useWebSearch: boolean,
  cooldownTracker?: AttemptCooldownTracker,
  now = Date.now()
): ModelAttempt[] {
  const candidates: ModelAttempt[] = [];

  if (useWebSearch) {
    for (const apiKey of candidateKeys) {
      candidates.push({ apiKey, model: 'gemini-3.5-flash-lite', withSearch: true });
      candidates.push({ apiKey, model: 'gemini-helium', withSearch: true });
    }
  }

  const nonSearchFlash: ModelAttempt[] = candidateKeys.map((apiKey) => ({
    apiKey,
    model: 'gemini-3.5-flash-lite',
    withSearch: false,
  }));
  const nonSearchHelium: ModelAttempt[] = candidateKeys.map((apiKey) => ({
    apiKey,
    model: 'gemini-helium',
    withSearch: false,
  }));

  if (cooldownTracker) {
    nonSearchFlash.sort((a, b) => cooldownTracker.getLatency(a) - cooldownTracker.getLatency(b));
    nonSearchHelium.sort((a, b) => cooldownTracker.getLatency(a) - cooldownTracker.getLatency(b));
  }

  candidates.push(...nonSearchFlash, ...nonSearchHelium);

  if (!cooldownTracker) return candidates;
  const active = candidates.filter((c) => !cooldownTracker.isCoolingDown(c, now));
  return active.length > 0 ? active : candidates.slice(0, 2);
}

