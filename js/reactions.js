// Touch reactions: what the agent does and says for each body region.
// Every line carries the id of its pre-generated clip in assets/audio, so a tap
// speaks instantly from the phone and only falls back to the server if the clip
// is missing. Nothing here is explicit; sensitive regions get a calm refusal.

export const REACTIONS = {
  head: {
    expression: 'smile',
    gesture: { tilt: -0.16, hold: 1100 },
    lines: [
      { id: 'touch.head.1', text: 'أيوه؟ سامعاك.' },
      { id: 'touch.head.2', text: 'خير يا أحمد؟' }
    ]
  },

  hair: {
    expression: 'happy',
    clip: 'idle_look_around',
    gesture: { tilt: 0.22, hold: 1400 },
    lines: [
      { id: 'touch.hair.1', text: 'شعري يا أحمد، خد بالك بقى.' },
      { id: 'touch.hair.2', text: 'لسه مصففة، بلاش لعب.' }
    ]
  },

  face: {
    expression: 'curious',
    gesture: { yaw: 0.24, hold: 1300 },
    lines: [
      { id: 'touch.face.1', text: 'شايفاك، عينك على عيني.' },
      { id: 'touch.face.2', text: 'بتبص على إيه؟' }
    ]
  },

  shoulder: {
    expression: 'smile',
    clip: 'idle_look_around',
    gesture: { yaw: 0.36, lean: 0.22, hold: 1500 },
    lines: [
      { id: 'touch.shoulder.1', text: 'محتاج حاجة؟ أنا هنا.' },
      { id: 'touch.shoulder.2', text: 'أيوه؟ قولي.' }
    ]
  },

  arm: {
    expression: 'soft',
    gesture: { tilt: 0.1, hold: 900 },
    lines: [
      { id: 'touch.arm.1', text: 'استنى لحظة، بفكر معاك.' },
      { id: 'touch.arm.2', text: 'أنا معاك، قولي.' }
    ]
  },

  hand: {
    expression: 'happy',
    clip: 'wave',
    gesture: { tilt: -0.08, hold: 1600 },
    lines: [
      { id: 'touch.hand.1', text: 'تشرفنا يا أحمد.' },
      { id: 'touch.hand.2', text: 'أهلاً بيك.' }
    ]
  },

  chest: {
    expression: 'serious',
    gesture: { shake: 1, hold: 1600 },
    step: { z: -0.07, yaw: 0.12, hold: 1600 },
    lines: [
      { id: 'touch.chest.1', text: 'لأ يا أحمد، ده مش مكانه. أنا مساعدتك في الشغل.' },
      { id: 'touch.chest.2', text: 'بلاش ده لو سمحت. أنا هنا أساعدك، مش أكتر.' }
    ]
  },

  waist: {
    expression: 'serious',
    gesture: { shake: 1, hold: 1600 },
    step: { z: -0.08, yaw: 0.2, hold: 1600 },
    lines: [
      { id: 'touch.waist.1', text: 'مش المكان ده. قولي محتاج إيه وأنا تحت أمرك.' },
      { id: 'touch.waist.2', text: 'خلينا في الشغل أحسن.' }
    ]
  },

  hips: {
    expression: 'serious',
    gesture: { shake: 1, hold: 1600 },
    step: { z: -0.09, yaw: 0.24, hold: 1600 },
    lines: [
      { id: 'touch.body.1', text: 'أيوه؟' },
      { id: 'touch.body.2', text: 'سامعاك.' }
    ]
  },

  leg: {
    expression: 'apologetic',
    gesture: { tilt: 0.12, hold: 1200 },
    step: { z: -0.05, yaw: 0.1, hold: 1200 },
    lines: [
      { id: 'touch.leg.1', text: 'خد بالك، أنا واقفة هنا.' },
      { id: 'touch.leg.2', text: 'أيوه؟' }
    ]
  },

  body: {
    expression: 'smile',
    gesture: { tilt: 0.08, hold: 900 },
    lines: [
      { id: 'touch.body.1', text: 'أيوه؟' },
      { id: 'touch.body.2', text: 'سامعاك.' }
    ]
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
  if (!lines || !lines.length) return null;
  return lines[Math.floor(Math.random() * lines.length)];
}
