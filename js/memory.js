// Persistent local store for the agent roster.
// Everything lives in localStorage on the device. Each agent keeps its own
// facts and its own conversation.

const KEY = 'layla.app.v2';

export const AVATARS = [
  { id: 'layla', file: 'assets/models/agent-layla.glb', thumb: 'assets/thumbs/agent-layla.png', label: 'أنثى — كاجوال' },
  { id: 'karim', file: 'assets/models/agent-karim.glb', thumb: 'assets/thumbs/agent-karim.png', label: 'ذكر — بدلة' },
  { id: 'hala', file: 'assets/models/agent-hala.glb', thumb: 'assets/thumbs/agent-hala.png', label: 'أنثى — بدلة' }
];

export const DEFAULT_OPENHANDS = 'https://app.all-hands.dev/api';

const seedAgents = () => ([
  {
    id: 'a-layla',
    name: 'ليلى',
    role: 'مساعدة شخصية',
    tone: 'warm',
    avatar: 'layla',
    accent: '#7aa2ff',
    voiceGender: 'female',
    gender: 'female',
    character: 'دافية وهادية، بتطمن وبتحب تساعد',
    pitch: 1.06,
    voiceName: '',
    serverVoice: 'ar-eg-assistant-1',
    greeting: 'أهلاً. أنا ليلى، مساعدتك الشخصية. المس أي حتة فيّ أو قولي محتاج إيه.',
    facts: [],
    history: [],
    createdAt: Date.now()
  },
  {
    id: 'a-karim',
    name: 'كريم',
    role: 'مساعد أعمال',
    tone: 'direct',
    avatar: 'karim',
    accent: '#8fe3c4',
    voiceGender: 'male',
    gender: 'male',
    character: 'جاد وعملي، بيجيب الخلاصة الأول ومش بيطوّل',
    pitch: 0.92,
    voiceName: '',
    serverVoice: 'ar-eg-assistant-11',
    greeting: 'أنا كريم. خلينا في الشغل: قولي المطلوب وأنا أرتّبه.',
    facts: [],
    history: [],
    createdAt: Date.now() + 1
  },
  {
    id: 'a-hala',
    name: 'هالة',
    role: 'مساعدة مشتريات',
    tone: 'direct',
    avatar: 'hala',
    accent: '#f0b27a',
    voiceGender: 'female',
    gender: 'female',
    character: 'نشيطة ومباشرة، بتحب الأرقام والمقارنات',
    pitch: 1.02,
    voiceName: '',
    serverVoice: 'ar-eg-commercial-9',
    greeting: 'هالة معاك. عروض الموردين والمقارنات عليّا.',
    facts: [],
    history: [],
    createdAt: Date.now() + 2
  }
]);

const defaults = () => ({
  activeId: 'a-layla',
  agents: seedAgents(),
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

// Agents saved before the Egyptian voices existed carry a Gemini prebuilt name.
// Map them once so every agent speaks with a native Egyptian voice.
const OLD_VOICES = {
  Kore: 'ar-eg-assistant-1', Leda: 'ar-eg-commercial-9', Aoede: 'ar-eg-assistant-12', Zephyr: 'ar-eg-concierge-9',
  Puck: 'ar-eg-assistant-11', Charon: 'ar-eg-advisor-7', Fenrir: 'ar-eg-advisor-6', Orus: 'ar-eg-advisor-8'
};

export function migrateVoices(agents) {
  for (const a of agents) {
    if (a && OLD_VOICES[a.serverVoice]) a.serverVoice = OLD_VOICES[a.serverVoice];
  }
}

export function avatarOf(agent) {
  return AVATARS.find(a => a.id === agent.avatar) || AVATARS[0];
}

export class Store {
  constructor() {
    this.data = this.#load();
    if (!this.data.agents.length) this.data.agents = seedAgents();
    if (!this.data.agents.find(a => a.id === this.data.activeId)) {
      this.data.activeId = this.data.agents[0].id;
    }
    this.save();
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
      serverVoice: avatar === 'karim' ? 'ar-eg-assistant-11' : (avatar === 'hala' ? 'ar-eg-commercial-9' : 'ar-eg-assistant-1'),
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
