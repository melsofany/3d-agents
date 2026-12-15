// Persistent local store for the agent roster.
// Everything lives in localStorage on the device. Each agent keeps its own
// facts and its own conversation.

const KEY = 'layla.app.v2';

// The voices Instinct's TTS accepts. There is no dedicated Arabic voice: the
// accent comes from the instructions stored beside the name, so a character is
// only Egyptian when both travel together.
export const SPEAK_VOICES = [
  'Achernar', 'Achird', 'Algenib', 'Algieba', 'Alnilam', 'Aoede', 'Autonoe',
  'Callirrhoe', 'Charon', 'Despina', 'Enceladus', 'Erinome', 'Fenrir', 'Gacrux',
  'Iapetus', 'Kore', 'Laomedeia', 'Leda', 'Orus', 'Puck', 'Pulcherrima',
  'Rasalgethi', 'Sadachbia', 'Sadaltager', 'Schedar', 'Sulafat', 'Umbriel',
  'Vindemiatrix', 'Zephyr', 'Zubenelgenubi'
];

export const VOICE_DEFAULT = 'Achird';

const VOICE_BY_GENDER = { female: 'Leda', male: 'Charon' };

export const AVATARS = [
  { id: 'layla', file: 'assets/models/agent-layla-custom.glb?v=2026-12-15-materials2', thumb: 'assets/thumbs/agent-layla.png?v=2026-12-14thumbs', label: 'أنثى — جاكيت نبيتي وتنورة', gender: 'female' },
  { id: 'karim', file: 'assets/models/agent-karim.glb', thumb: 'assets/thumbs/agent-karim.png?v=2026-12-14thumbs', label: 'ذكر — بدلة', gender: 'male' },
  { id: 'hala', file: 'assets/models/agent-hala.glb', thumb: 'assets/thumbs/agent-hala.png?v=2026-12-14thumbs', label: 'أنثى — بدلة', gender: 'female' },
  { id: 'accountant', file: 'assets/models/agent-accountant.glb', thumb: 'assets/thumbs/agent-accountant.png?v=2026-12-14thumbs', label: 'ذكر — بدلة كحلي', gender: 'male' },
  { id: 'supervisor', file: 'assets/models/agent-supervisor.glb', thumb: 'assets/thumbs/agent-supervisor.png?v=2026-12-14thumbs', label: 'ذكر — سترتة موقع', gender: 'male' },
  { id: 'analyst', file: 'assets/models/agent-analyst.glb', thumb: 'assets/thumbs/agent-analyst.png?v=2026-12-14thumbs', label: 'ذكر — قميص', gender: 'male' },
  { id: 'security', file: 'assets/models/agent-security.glb', thumb: 'assets/thumbs/agent-security.png?v=2026-12-14thumbs', label: 'ذكر — ملابس عملية', gender: 'male' }
];

// The roster this store started with, before the four new characters existed.
const ORIGINAL_SEEDS = ['a-nour', 'a-siraj', 'a-hala'];

export const DEFAULT_OPENHANDS = 'https://app.all-hands.dev/api';

// The roster is the real agents, not lookalikes: the name, the role and the
// `character` slug the bridge routes to all belong to the same person.
// Only two faces ship today, so only the two characters whose body matches
// their voice are seeded. أمين and the rest arrive with their models.
const seedAgents = () => ([
  {
    id: 'a-nour',
    name: 'نور',
    role: 'سكرتيرة',
    character: 'nour',
    tone: 'warm',
    avatar: 'layla',
    accent: '#7aa2ff',
    voiceGender: 'female',
    gender: 'female',
    characterLine: 'دافية وهادية، بتطمن وبتحب تساعد، وبتشتغل على إيميلات أحمد',
    pitch: 1.06,
    voiceName: '',
    serverVoice: 'Leda',
    serverVoiceStyle: 'Egyptian Arabic, warm and calm, like a trusted secretary.',
    greeting: 'أهلاً. أنا نور، سكرتيرتك. المس أي حتة فيّ أو قولي محتاج إيه.',
    facts: [],
    history: [],
    createdAt: Date.now()
  },
  {
    id: 'a-siraj',
    name: 'سراج',
    role: 'توريد وتسعير',
    character: 'siraj',
    tone: 'direct',
    avatar: 'karim',
    accent: '#8fe3c4',
    voiceGender: 'male',
    gender: 'male',
    characterLine: 'جاد وعملي، بيجيب الخلاصة الأول ومش بيطوّل، وشغله عروض الأسعار',
    pitch: 0.92,
    voiceName: '',
    serverVoice: 'Charon',
    serverVoiceStyle: 'Egyptian Arabic, practical and serious, steady pace.',
    greeting: 'أنا سراج. خلينا في الشغل: قولي المطلوب وأنا أرتّبه.',
    facts: [],
    history: [],
    createdAt: Date.now() + 1
  },
  {
    id: 'a-amin',
    name: 'أمين',
    role: 'محاسب الخديوي',
    character: 'amin',
    tone: 'direct',
    avatar: 'accountant',
    accent: '#c9b18a',
    voiceGender: 'male',
    gender: 'male',
    characterLine: 'دقيق ومرتّب، بيراجع كل رقم مرتين ومبيحبش الافتراضات',
    pitch: 0.88,
    voiceName: '',
    serverVoice: 'Charon',
    serverVoiceStyle: 'Egyptian Arabic, precise and measured, like a careful accountant reading figures.',
    greeting: 'أمين. الحسابات والمراجعة معايا. ابعتلي الأرقام وأنا أطابقها.',
    facts: [],
    history: [],
    createdAt: Date.now() + 3
  },
  {
    id: 'a-hazem',
    name: 'حازم',
    role: 'مشرف مواقع',
    character: 'hazem',
    tone: 'direct',
    avatar: 'supervisor',
    accent: '#f08a3c',
    voiceGender: 'male',
    gender: 'male',
    characterLine: 'ميداني وصريح، بيحب الجدول والملاحظات اللي على الأرض',
    pitch: 0.9,
    voiceName: '',
    serverVoice: 'Charon',
    serverVoiceStyle: 'Egyptian Arabic, blunt site-supervisor tone, short sentences, no fuss.',
    greeting: 'حازم. مواقع ومقاولات. قولي الموقع وأنا أقولك الواقف إيه.',
    facts: [],
    history: [],
    createdAt: Date.now() + 4
  },
  {
    id: 'a-raseed',
    name: 'راصد',
    role: 'محلل طلبات التسعير',
    character: 'raseed',
    tone: 'warm',
    avatar: 'analyst',
    accent: '#9fc8e8',
    voiceGender: 'male',
    gender: 'male',
    characterLine: 'هادي ومتأني، بيقرا المستندات ويطلّع منها الخلاصة',
    pitch: 1.0,
    voiceName: '',
    serverVoice: 'Charon',
    serverVoiceStyle: 'Egyptian Arabic, calm analyst voice, explains what the documents actually say.',
    greeting: 'أنا راصد. طلبات التسعير والمقارنات المكتبية عليّا.',
    facts: [],
    history: [],
    createdAt: Date.now() + 5
  },
  {
    id: 'a-hares',
    name: 'حارس',
    role: 'أمن ونظم',
    character: 'hares',
    tone: 'direct',
    avatar: 'security',
    accent: '#7f8fa6',
    voiceGender: 'male',
    gender: 'male',
    characterLine: 'حذر ومنظّم، بيسأل عن الصلاحيات قبل أي خطوة',
    pitch: 0.86,
    voiceName: '',
    serverVoice: 'Charon',
    serverVoiceStyle: 'Egyptian Arabic, guarded and organised, asks who is allowed before acting.',
    greeting: 'حارس. الأمن والصلاحيات معايا. قولي إيه المطلوب ومين المفروض يوصله.',
    facts: [],
    history: [],
    createdAt: Date.now() + 6
  }
]);

const defaults = () => ({
  activeId: 'a-nour',
  agents: seedAgents(),
  outbox: [],
  userName: '',
  settings: { voice: true, rate: 0.95, lang: 'ar-EG' },
  openhands: { key: '', endpoint: DEFAULT_OPENHANDS },
  firstSeen: Date.now()
});

function merge(base, saved) {
  if (!saved || typeof saved !== 'object') return base;
  for (const k of Object.keys(base)) {
    if (saved[k] === undefined) continue;
    if (base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      base[k] = merge(base[k], saved[k]);
    } else {
      base[k] = saved[k];
    }
  }
  return base;
}

// Agents saved before the roster became the real team carry the old ids and no
// `character` slug. A device that never used them is simply reseeded; a device
// that did keeps its agents and its memory, and gains the slug.
const OLD_CHARACTERS = { 'a-layla': 'nour', 'a-karim': 'siraj', 'a-hala': 'amin' };

export function migrateRoster(agents) {
  if (!Array.isArray(agents) || !agents.length) return agents;
  const untouched = agents.every((a) => OLD_CHARACTERS[a.id]
    && !(a.facts && a.facts.length)
    && !(a.history && a.history.length));
  if (untouched) {
    const seeded = seedAgents();
    agents.length = 0;
    agents.push(...seeded);
    return agents;
  }
  for (const a of agents) {
    if (!a.character && OLD_CHARACTERS[a.id]) a.character = OLD_CHARACTERS[a.id];
  }
  return agents;
}

// An agent saved by an older build can carry a voice name that does not exist
// (the ar-eg-* names, or a prebuilt one) and no instructions at all. A name
// without instructions speaks fusha, so both are repaired together.
export function migrateVoices(agents) {
  for (const a of agents) {
    if (!a) continue;
    if (!SPEAK_VOICES.includes(a.serverVoice)) {
      const male = a.gender === 'male' || a.voiceGender === 'male';
      a.serverVoice = male ? VOICE_BY_GENDER.male : VOICE_BY_GENDER.female;
    }
    if (!a.serverVoiceStyle) a.serverVoiceStyle = 'Egyptian Arabic, natural and clear.';
  }
}

export function avatarOf(agent) {
  return AVATARS.find(a => a.id === agent.avatar) || AVATARS[0];
}

export class Store {
  constructor() {
    this.data = this.#load();
    if (!this.data.agents.length) this.data.agents = seedAgents();
    this.#addNewRoster();
    if (!this.data.agents.find(a => a.id === this.data.activeId)) {
      this.data.activeId = this.data.agents[0].id;
    }
    this.save();
  }

  /**
   * A new character has to reach a phone that already has the app, not only a
   * fresh install. Anything seeded after this store was made is added once; a
   * character the user deleted is remembered as gone and never comes back.
   */
  #addNewRoster() {
    const seen = Array.isArray(this.data.seededIds) ? this.data.seededIds : null;
    const present = new Set(this.data.agents.map((a) => a.id));
    if (!seen) {
      // First run on this build. The three original characters count as already
      // seeded, so anyone who deleted one does not get it back; the newer ones do
      // arrive, which is the whole point.
      this.data.seededIds = this.data.agents
        .map((a) => a.id)
        .filter((id) => ORIGINAL_SEEDS.includes(id));
    }
    const known = new Set(this.data.seededIds || []);
    for (const seed of seedAgents()) {
      if (present.has(seed.id) || known.has(seed.id)) continue;
      this.data.agents.push(seed);
      this.data.seededIds.push(seed.id);
      present.add(seed.id);
    }
  }

  #load() {
    try {
      const raw = localStorage.getItem(KEY);
      const base = defaults();
      if (!raw) return base;
      const parsed = JSON.parse(raw);
      // agents array is replaced wholesale so added/removed agents stick
      const merged = merge(base, parsed);
      if (Array.isArray(parsed.agents) && parsed.agents.length) merged.agents = parsed.agents;
      migrateVoices(merged.agents);
      migrateRoster(merged.agents);
      return merged;
    } catch (e) {
      console.warn('store load failed', e);
      return defaults();
    }
  }

  save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.data));
    } catch (e) {
      console.warn('store save failed', e);
    }
  }

  /* ---------------- agents ---------------- */

  get agents() { return this.data.agents; }

  get activeId() { return this.data.activeId; }

  setActive(id) {
    if (!this.data.agents.find(a => a.id === id)) return;
    this.data.activeId = id;
    this.save();
  }

  getAgent(id) { return this.data.agents.find(a => a.id === id) || null; }

  updateAgent(id, patch) {
    const a = this.getAgent(id);
    if (!a) return null;
    Object.assign(a, patch);
    this.save();
    return a;
  }

  addAgent({ name, role, tone = 'warm', avatar = 'layla', accent = '#7aa2ff' }) {
    const agent = {
      id: 'a-' + Math.random().toString(36).slice(2, 8),
      name: String(name || 'وكيل').trim().slice(0, 24),
      role: String(role || 'مساعد').trim().slice(0, 30),
      tone,
      avatar,
      accent,
      voiceGender: avatar === 'karim' ? 'male' : 'female',
      pitch: avatar === 'karim' ? 0.92 : 1.04,
      voiceName: '',
      serverVoice: avatar === 'karim' ? VOICE_BY_GENDER.male : VOICE_BY_GENDER.female,
      serverVoiceStyle: 'Egyptian Arabic, natural and clear.',
      greeting: `أهلاً. أنا ${String(name || 'وكيل').trim()}. تحت أمرك.`,
      facts: [],
      history: [],
      createdAt: Date.now()
    };
    this.data.agents.push(agent);
    this.save();
    return agent;
  }

  removeAgent(id) {
    this.data.agents = this.data.agents.filter(a => a.id !== id);
    // deleted on purpose: do not re-seed it on the next open
    if (!Array.isArray(this.data.seededIds)) this.data.seededIds = [];
    if (!this.data.seededIds.includes(id)) this.data.seededIds.push(id);
    if (this.data.activeId === id) this.data.activeId = (this.data.agents[0] || {}).id || null;
    this.save();
  }

  /* ---------------- per-agent memory ---------------- */

  facts(id) {
    const a = this.getAgent(id);
    return a ? a.facts : [];
  }

  addFact(id, text) {
    const a = this.getAgent(id);
    const t = String(text || '').trim();
    if (!a || !t) return null;
    const dup = a.facts.find(f => f.text === t);
    if (dup) return dup;
    const fact = { id: 'f' + Date.now().toString(36), text: t, ts: Date.now() };
    a.facts.unshift(fact);
    if (a.facts.length > 80) a.facts.length = 80;
    this.save();
    return fact;
  }

  removeFact(id, factId) {
    const a = this.getAgent(id);
    if (!a) return;
    a.facts = a.facts.filter(f => f.id !== factId);
    this.save();
  }

  history(id) {
    const a = this.getAgent(id);
    return a ? a.history : [];
  }

  addMessage(id, role, text) {
    const a = this.getAgent(id);
    const t = String(text || '').trim();
    if (!a || !t) return;
    a.history.push({ role, text: t, ts: Date.now() });
    if (a.history.length > 200) a.history = a.history.slice(-200);
    this.save();
  }

  /* ---------------- outbox: messages still owed an answer ---------------- */

  /** Every queued message, newest last, for one character or for all of them. */
  outbox(id) {
    const list = Array.isArray(this.data.outbox) ? this.data.outbox : [];
    return id ? list.filter((m) => m.agentId === id) : list.slice();
  }

  /**
   * Keep a message until its answer arrives. The id is the same on a retry, so
   * the bridge never turns one question into two.
   */
  queueOutbox({ agentId, text, clientId }) {
    if (!Array.isArray(this.data.outbox)) this.data.outbox = [];
    if (this.data.outbox.some((m) => m.clientId === clientId)) return null;
    const entry = { agentId, text: String(text || '').trim(), clientId, at: Date.now() };
    if (!entry.text) return null;
    this.data.outbox.push(entry);
    const mine = this.data.outbox.filter((m) => m.agentId === agentId);
    if (mine.length > 20) {
      const drop = new Set(mine.slice(0, mine.length - 20).map((m) => m.clientId));
      this.data.outbox = this.data.outbox.filter((m) => !drop.has(m.clientId));
    }
    this.save();
    return entry;
  }

  dropOutbox(clientId) {
    if (!Array.isArray(this.data.outbox)) return;
    const before = this.data.outbox.length;
    this.data.outbox = this.data.outbox.filter((m) => m.clientId !== clientId);
    if (this.data.outbox.length !== before) this.save();
  }

  clearAgentMemory(id) {
    const a = this.getAgent(id);
    if (!a) return;
    a.facts = [];
    a.history = [];
    this.save();
  }

  /* ---------------- global bits ---------------- */

  get userName() { return this.data.userName || ''; }
  set userName(v) { this.data.userName = String(v || '').trim().slice(0, 24); this.save(); }

  get settings() { return this.data.settings; }
  setSettings(patch) { Object.assign(this.data.settings, patch); this.save(); }

  get openhands() { return this.data.openhands; }
  setOpenHands(patch) { Object.assign(this.data.openhands, patch); this.save(); }
}
