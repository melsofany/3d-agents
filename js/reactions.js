// Touch reactions: what she does and says for each body region.
// Everything here is non-explicit and polite. Sensitive regions get a calm,
// respectful refusal, not a joke.

export const REACTIONS = {
  head: {
    expression: 'smile',
    gesture: { tilt: -0.16, hold: 1100 },
    lines: ['أيوه؟ سامعاك.', 'خير يا أحمد؟', 'تحت أمرك.']
  },
  hair: {
    expression: 'happy',
    clip: 'idle_look_around',
    gesture: { tilt: 0.22, hold: 1400 },
    lines: ['شعري يا أحمد، خد بالك بقى.', 'لسه مصففة، بلاش لعب.']
  },
  face: {
    expression: 'curious',
    gesture: { yaw: 0.24, hold: 1300 },
    lines: ['شايفاك، عينك على عيني.', 'بتبص على إيه؟']
  },
  shoulder: {
    expression: 'smile',
    clip: 'idle_look_around',
    gesture: { yaw: 0.36, lean: 0.22, hold: 1500 },
    lines: ['محتاج حاجة؟ أنا هنا.', 'أيوه؟ قولي.']
  },
  arm: {
    expression: 'soft',
    gesture: { tilt: 0.1, hold: 900 },
    lines: ['استنى لحظة، بفكر معاك.', 'إيدي في إيدك.']
  },
  hand: {
    expression: 'happy',
    clip: 'wave',
    gesture: { tilt: -0.08, hold: 1600 },
    lines: ['تشرفنا يا أحمد.', 'أهلاً بيك.']
  },
  chest: {
    expression: 'serious',
    gesture: { shake: 1, hold: 1600 },
    step: { z: -0.07, yaw: 0.12, hold: 1600 },
    lines: [
      'لأ يا أحمد، ده مش مكانه. أنا مساعدتك في الشغل.',
      'بلاش ده لو سمحت. أنا هنا أساعدك، مش أكتر.'
    ]
  },
  waist: {
    expression: 'serious',
    gesture: { shake: 1, hold: 1600 },
    step: { z: -0.08, yaw: 0.2, hold: 1600 },
    lines: ['مش المكان ده. قولي محتاج إيه وأنا تحت أمرك.', 'خلينا في الشغل أحسن.']
  },
  hips: {
    expression: 'serious',
    gesture: { shake: 1, hold: 1600 },
    step: { z: -0.09, yaw: 0.24, hold: 1600 },
    lines: ['مش المكان ده. قولي محتاج إيه وأنا تحت أمرك.']
  },
  leg: {
    expression: 'apologetic',
    gesture: { tilt: 0.12, hold: 1200 },
    step: { z: -0.05, yaw: 0.1, hold: 1200 },
    lines: ['خد بالك، أنا واقفة هنا.', 'أيوه؟']
  },
  body: {
    expression: 'smile',
    gesture: { tilt: 0.08, hold: 900 },
    lines: ['أيوه؟', 'سامعاك.']
  }
};

export const COOLDOWN_MS = {
  hand: 1200,
  hair: 1400,
  chest: 1800,
  waist: 1800,
  hips: 1800,
  leg: 1400,
  default: 1000
};

export function pickLine(reaction) {
  const lines = reaction && reaction.lines;
  if (!lines || !lines.length) return '';
  return lines[Math.floor(Math.random() * lines.length)];
}
