// Pre-generated speech for the fixed lines: greetings, touch reactions,
// acknowledgements, status lines. Playing a local file is instant, works
// offline and costs nothing, so the server is only used for free-form replies.
//
// Files live at assets/audio/{voice}/{id}.m4a (AAC, 48 kbps mono) and are described by
// assets/audio/manifest.json. A line with no file listed falls back to the
// server, so a missing clip never breaks anything.

let manifest = null;
let loading = null;

export function loadPhrases() {
  if (manifest) return Promise.resolve(manifest);
  if (loading) return loading;
  loading = fetch('assets/audio/manifest.json', { cache: 'force-cache' })
    .then((r) => (r.ok ? r.json() : null))
    .then((m) => { manifest = m; return m; })
    .catch(() => null);
  return loading;
}

function voiceOf(avatar) {
  if (!manifest) return avatar;
  return (manifest.folders && manifest.folders[avatar]) || avatar;
}

/** The local file for a phrase, or null when this phrase has no recording. */
export function phraseUrl(avatar, id) {
  if (!manifest || !id) return null;
  const v = voiceOf(avatar);
  const own = manifest.agents && manifest.agents[v] && manifest.agents[v].phrases;
  if ((own && own[id]) || (manifest.common && manifest.common[id])) {
    return `assets/audio/${v}/${id}.m4a`;
  }
  return null;
}

/** The written line, so subtitles match the audio exactly. */
export function phraseText(avatar, id) {
  if (!manifest || !id) return '';
  const v = voiceOf(avatar);
  const own = manifest.agents && manifest.agents[v] && manifest.agents[v].phrases;
  return (own && own[id]) || (manifest.common && manifest.common[id]) || '';
}

/** Every phrase id an agent has a recording for. */
export function phraseIds(avatar) {
  if (!manifest) return [];
  const v = voiceOf(avatar);
  const own = (manifest.agents && manifest.agents[v] && manifest.agents[v].phrases) || {};
  return [...Object.keys(manifest.common || {}), ...Object.keys(own)];
}
