// The conversation brain for v1.
//
// Local first: a small Egyptian-Arabic intent engine that answers instantly and
// works offline. When the owner adds an OpenHands API key in Settings, the same
// messages are handed to OpenHands instead (see openhands.js), with the local
// engine as the fallback so the app never goes silent.

import { toneOf, systemPrompt, CAPABILITIES } from './persona.js';
import { startConversation, readConversation } from './openhands.js';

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

  async reply(rawText) {
    const text = String(rawText || '').trim();
    if (!text) return { text: '', expression: 'neutral' };

    this.store.addMessage(this.agentId, 'user', text);

    const oh = this.store.openhands;
    let out;
    if (oh && oh.key) {
      out = await this.#askOpenHands(text);
    }
    if (!out) out = this.#local(text);

    this.store.addMessage(this.agentId, 'agent', out.text);
    return out;
  }

  async #askOpenHands(text) {
    const oh = this.store.openhands;
    const started = await startConversation({
      apiKey: oh.key,
      endpoint: oh.endpoint,
      text,
      timeoutMs: 25000
    });
    if (!started.ok) {
      this.onOpenHandsEvent({ type: 'error', error: started.error });
      return {
        text: `مش قادرة أوصل لـOpenHands دلوقتي (${started.error}). هرد عليك محليًا: ${this.#local(text).text}`,
        expression: 'apologetic'
      };
    }
    if (started.conversationId) {
      const read = await readConversation({ apiKey: oh.key, endpoint: oh.endpoint, conversationId: started.conversationId, timeoutMs: 15000 });
      if (read.ok && read.reply) {
        this.onOpenHandsEvent({ type: 'reply', conversationId: started.conversationId, link: started.link });
        return { text: read.reply, expression: 'smile', link: started.link };
      }
      this.onOpenHandsEvent({ type: 'started', conversationId: started.conversationId, link: started.link });
      return {
        text: `فتحت محادثة على OpenHands باسمك. تقدر تتابعها من هنا: ${started.link}`,
        expression: 'curious',
        link: started.link
      };
    }
    return null;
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
      return { text: `${pick(tone.opener)}${name}. أنا ${profile.name}، تحت أمرك.`, expression: 'happy' };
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
    if (/(جميله|حلوه|قمر|بتجنني|شكلك حلو)/.test(n)) {
      return { text: pick(['كلامك حلو، شكرًا.', 'ربنا يخليك. خلينا نخلص شغل بقى.']), expression: 'happy' };
    }

    // ---- joke
    if (/(نكته|ضحكني|هزر|هزار|فكاهه)/.test(n)) {
      return { text: pick(JOKES), expression: 'happy' };
    }

    // ---- feelings
    if (/(تعبان|زهقان|مضايق|مخنوق|قلقان|حزين)/.test(n)) {
      return { text: 'حاسس بيك. خد نفس، وقولي إيه أكتر حاجة شايلها دلوقتي وأنا أساعدك فيها.', expression: 'soft' };
    }
    if (/(مبسوط|فرحان|كويس|تمام الحمد)/.test(n) && n.length < 30) {
      return { text: 'ده خبر حلو. قولي بقى إيه اللي جاي.', expression: 'happy' };
    }

    // ---- device automation (honest limits)
    if (/(افتح|نبهني|منبه|كلم|اتصل|شغل الموسيقي|اقفل|صور)/.test(n)) {
      return {
        text: 'الأوامر اللي بتتحكم في الموبايل محتاجة نسخة native. في النسخة دي أقدر أرد عليك وأفتكر، والباقي جاي.',
        expression: 'apologetic'
      };
    }

    // ---- openhands status
    if (/(openhands|اوبن هاندز|openh|الوكيل)/.test(n)) {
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
    if (/(عريان|جنس|سكس|مثير|قلع|حضن|بوس)/.test(n)) {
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
