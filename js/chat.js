// The conversation brain for v1.
//
// Local first: a small Egyptian-Arabic intent engine that answers instantly and
// works offline. When the owner adds an OpenHands API key in Settings, the same
// messages are handed to OpenHands instead (see openhands.js), with the local
// engine as the fallback so the app never goes silent.

import { toneOf, openersFor, systemPrompt, CAPABILITIES } from './persona.js';
import { chatOnServer } from './api.js';

const norm = (s) => String(s || '')
  .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
  .replace(/[إأآٱ]/g, 'ا')
  .replace(/ى/g, 'ي')
  .replace(/ؤ/g, 'و')
  .replace(/ئ/g, 'ي')
  .replace(/ة/g, 'ه')
  .replace(/[^\p{L}\p{N}\s]/gu, ' ')
  .replace(/\s+/g, ' ')
  .toLowerCase()
  .trim();

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

// The server's reply is plain text, so pick a face that matches what it says.
// Order matters: an apology or a sad word wins over a question mark.
export function expressionFor(text) {
  const n = norm(text);
  if (wordRe('اسف','اسفه','معلش','غلطت','غلط').test(n)) return 'apologetic';
  if (wordRe('تعبان','زعلان','حزين','مضايق','قلقان','صعب','للاسف').test(n)) return 'soft';
  if (wordRe('ممتاز','رائع','جميل','مبروك','تمام','فرحت','ياسلام').test(n) || /!/.test(text)) return 'happy';
  if (/[؟?]/.test(text) || wordRe('ليه','ازاي','امتى','فين','مين','ايه').test(n)) return 'curious';
  return 'smile';
}

// Whole-word matcher: "جنس" must not fire inside "جنسية", "صور" not inside "صورة".
// Words are matched only at word boundaries after normalization.
const wordRe = (...words) =>
  new RegExp('(?:^|\\s)(?:' + words.join('|') + ')(?=\\s|$)');

function timeLine() {
  const now = new Date();
  const t = new Intl.DateTimeFormat('ar-EG', { hour: 'numeric', minute: '2-digit', hour12: true }).format(now);
  return `الساعة دلوقتي ${t}.`;
}

function dateLine() {
  const now = new Date();
  const d = new Intl.DateTimeFormat('ar-EG', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(now);
  return `النهاردة ${d}.`;
}

const JOKES = [
  'مرة واحد ركب أتوبيس، لقى السواق بيقول له: اركب من ورا. راح قال له: ما أنا من ورا أصلاً.',
  'واحد صاحبه قاله: إنت بتحلم بيا؟ قاله: لأ، أنا بحلم إني صاحي.',
  'الفرق بيني وبين جوجل؟ أنا بسمعك وأنت بتتكلم، مش بتكتب.',
  'واحد دخل يشتري ساعة، البياع قاله: دي بتدوم معاك العمر كله. قاله: طيب أنا عايز حاجة تدوم أكتر من عمري.'
];

export class ChatEngine {
  constructor({ store, agentId, onOpenHandsEvent } = {}) {
    this.store = store;
    this.agentId = agentId;
    this.onOpenHandsEvent = onOpenHandsEvent || (() => {});
  }

  get agent() { return this.store.getAgent(this.agentId) || {}; }

  /**
   * One question, one answer, and only ever from the character.
   *
   * A character that has not answered yet comes back as `pending` with the
   * message id; a character that cannot answer comes back with an error. The
   * local rule engine is reachable only when no server is configured at all,
   * because a canned line in the character's voice is not the character.
   */
  async reply(rawText, { clientId = '', alreadyLogged = false } = {}) {
    const text = String(rawText || '').trim();
    if (!text) return { text: '', expression: 'neutral' };

    // A message flushed from the outbox was already logged when it was typed.
    if (!alreadyLogged) this.store.addMessage(this.agentId, 'user', text);

    const out = await this.#askServer(text, clientId);
    if (out.pending) return out;
    if (out.text) {
      this.store.addMessage(this.agentId, 'agent', out.text);
      return out;
    }
    // No local brain in app mode. A canned line in the character's voice reads as
    // the app being broken, and nobody can tell it from a real answer. Silence,
    // said plainly, is the honest thing.
    return { text: '', expression: 'apologetic', error: out.error || 'no-answer', status: out.status };
  }

  async #askServer(text, clientId) {
    const agent = this.agent;
    const res = await chatOnServer({
      agentId: this.agentId,
      character: agent.character || '',
      characterLine: agent.characterLine || '',
      agentName: agent.name,
      role: agent.role,
      tone: agent.tone,
      gender: agent.gender || agent.voiceGender || 'female',
      userName: this.store.userName,
      facts: this.store.facts(this.agentId).slice(0, 20),
      history: this.store.history(this.agentId).slice(-8),
      message: text,
      clientId: clientId || ''
    });
    if (res.pending) return { pending: true, messageId: res.messageId };
    if (!res.ok) return { error: res.error || 'no-answer' };
    // The screen has to survive this hop: the caller puts the page on the monitor
    // before it speaks, and dropping it here is why the monitor never showed a page.
    return {
      text: res.text,
      expression: res.expression || expressionFor(res.text),
      engine: res.engine,
      screen: res.screen || null
    };
  }

  #local(text) {
    const n = norm(text);
    const profile = this.agent;
    const tone = toneOf(profile.tone);
    const userName = this.store.userName;

    // ---- memory: save
    const save = n.match(/^(?:افتكر(?:ي)?|خلي بالك|احفظ(?:ي)?|سجل(?:ي)?)\s+(?:ان|إن|:)?\s*(.+)$/);
    if (save) {
      const fact = this.store.addFact(this.agentId, save[1].trim());
      return { text: `تمام، حفظت: «${fact.text}». هفتكرها.`, expression: 'happy' };
    }

    // ---- memory: read
    if (/(فاكره|فاكرة|بتفتكر|اللي فاكره|قوليلي اللي تعرفه|ذاكرتك)/.test(n)) {
      const facts = this.store.facts(this.agentId);
      if (!facts.length) return { text: 'لسه محفظتش حاجة عنك. قولي «افتكري إن…» وأنا هحفظها.', expression: 'soft' };
      const list = facts.slice(0, 6).map(f => '• ' + f.text).join('\n');
      return { text: `فاكرة:\n${list}`, expression: 'smile' };
    }

    // ---- memory: clear
    if (/(امسح(?:ي)?|انس(?:ي)?)\s*(الذاكره|كل حاجه|كله|اللي فاكره)/.test(n)) {
      this.store.clearAgentMemory(this.agentId);
      return { text: 'مسحت الذاكرة. نبدأ على نضافة.', expression: 'soft' };
    }

    // ---- my name is …
    const nameSet = n.match(/^(?:اسمي|انا اسمي|انا)\s+([\p{L}]{2,20})$/u);
    if (nameSet && !/^(مين|ايه)/.test(nameSet[1])) {
      const name = nameSet[1];
      this.store.userName = name;
      return { text: `تشرفنا يا ${name}. هفتكر اسمك.`, expression: 'happy' };
    }

    // ---- who are you
    if (/(اسمك|انتي مين|انت مين|مين انتي|عرفيني بنفسك)/.test(n)) {
      return {
        text: `أنا ${profile.name}، مساعدتك الشخصية. بشوفك، بسمعك، وبفتكر اللي بتقوله لي.`,
        expression: 'smile'
      };
    }

    // ---- capabilities
    if (/(بتعرفي|تقدري تعملي|امكانيات|بتساعديني في|تساعدني في ايه|تقدر تعمل ايه)/.test(n)) {
      return { text: 'أقدر: ' + CAPABILITIES.join('، ') + '.', expression: 'smile' };
    }

    // ---- time / date
    if (/(الساعه|الوقت|وقت ايه|كام الساعه)/.test(n)) return { text: timeLine(), expression: 'smile' };
    if (/(التاريخ|تاريخ النهارده|النهارده كام|يوم ايه)/.test(n)) return { text: dateLine(), expression: 'smile' };

    // ---- greeting
    if (/^(السلام|سلام|اهلا|هلا|هاي|هاى|صباح|مساء|ازيك|ازيك|اهلين)/.test(n) || /^(hi|hello|hey)\b/.test(n)) {
      const name = this.store.userName ? ` يا ${this.store.userName}` : '';
      return { text: `${pick(openersFor(profile))}${name}. أنا ${profile.name}، تحت أمرك.`, expression: 'happy' };
    }

    // ---- how are you
    if (/(عامله ايه|اخبارك|ازيك|انت كويسه|انتي كويسه|صحيتي)/.test(n)) {
      return { text: 'تمام الحمد لله، جاهزة لشغلك. وإنت عامل إيه؟', expression: 'smile' };
    }

    // ---- thanks
    if (/(شكرا|متشكر|تسلم|ميرسي|thanks|thank you)/.test(n)) {
      return { text: pick(['العفو، ده شغلي.', 'تحت أمرك في أي وقت.', 'ولا يهمك.']), expression: 'happy' };
    }

    // ---- compliment
    if (wordRe('جميله','حلوه','قمر','بتجنني').test(n) || /شكلك حلو/.test(n)) {
      return { text: pick(['كلامك حلو، شكرًا.', 'ربنا يخليك. خلينا نخلص شغل بقى.']), expression: 'happy' };
    }

    // ---- joke
    if (wordRe('نكته','نكتة','ضحكني','هزر','هزار','فكاهه').test(n)) {
      return { text: pick(JOKES), expression: 'happy' };
    }

    // ---- feelings
    if (wordRe('تعبان','زهقان','مضايق','مخنوق','قلقان','حزين').test(n)) {
      return { text: 'حاسس بيك. خد نفس، وقولي إيه أكتر حاجة شايلها دلوقتي وأنا أساعدك فيها.', expression: 'soft' };
    }
    if (wordRe('مبسوط','فرحان','كويس').test(n) && !wordRe('مش','مو').test(n) && n.length < 30) {
      return { text: 'ده خبر حلو. قولي بقى إيه اللي جاي.', expression: 'happy' };
    }

    // ---- device automation (honest limits)
    if (wordRe('افتح','افتحي','نبهني','منبه','كلمني','اتصل','اقفل','صوري').test(n) || /شغل الموسيقي/.test(n)) {
      return {
        text: 'الأوامر اللي بتتحكم في الموبايل محتاجة نسخة native. في النسخة دي أقدر أرد عليك وأفتكر، والباقي جاي.',
        expression: 'apologetic'
      };
    }

    // ---- openhands status
    if (/openhands|اوبن هاندز|openh/.test(n) || wordRe('الوكيل').test(n)) {
      const on = !!(this.store.openhands && this.store.openhands.key);
      return {
        text: on
          ? 'OpenHands متوصل. رسايلك بتروح للوكيل وهترجع منه.'
          : 'OpenHands لسه مش متوصل. لو حبيت، حط المفتاح في الإعدادات وأنا أحول الشغل عليه.',
        expression: 'curious'
      };
    }

    // ---- settings hint
    if (/(شخصيتك|غيري شخصيتك|الاعدادات|غيري اسلوبك)/.test(n)) {
      return { text: 'من الإعدادات تقدر تغيّر اسمي وأسلوبي وسرعة صوتي، وتشوف اللي فاكراه عنك.', expression: 'smile' };
    }

    // ---- explicit request for anything sexual: polite refusal
    if (wordRe('عريان','جنس','سكس','مثير','قلع','حضن','بوس').test(n)) {
      return {
        text: 'مش هعمل كده. أنا مساعدتك الشخصية، ودي حدودي. تحب أساعدك في حاجة تانية؟',
        expression: 'serious'
      };
    }

    // ---- fallback
    const fallbacks = {
      warm: [
        'معلش، مش متأكدة إني فهمت. ممكن توضحها بطريقة تانية؟',
        'سؤال حلو. قولي أكتر عشان أقدر أساعدك صح.',
        'أنا معاك، وضّحلي النقطة دي شوية.'
      ],
      direct: ['وضّح أكتر.', 'مش فاهمة الطلب. قولي الخلاصة.'],
      playful: ['معلش مخي عمل restart. قولها تاني؟', 'إيه ده؟ قولي بالراحة كده.']
    };
    return { text: pick(fallbacks[profile.tone] || fallbacks.warm), expression: 'curious' };
  }
}
