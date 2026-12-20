import type { Lang } from './hms';

/**
 * Reads a yes or no out of a caller's answer (English, Tamil, or the two mixed). Anything unclear
 * is undefined: the caller is asked once more, and silence or doubt counts as no.
 */
export function yesOrNo(text: string): boolean | undefined {
  // Keep letters, digits and combining marks (Tamil vowel signs are marks).
  const t = ` ${text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}'\s]/gu, ' ').replace(/\s+/g, ' ')} `;
  const has = (words: string[]) => words.some((w) => (/[\u0080-\uffff]/.test(w) ? t.includes(w) : t.includes(` ${w} `)));
  // Doubt is not consent.
  if (has(['not sure', 'unsure', "don't know", 'dont know', 'do not know', 'maybe', 'தெரியவில்லை', 'தெரியல'])) return undefined;
  // "No problem" and "of course" mean yes, so they come before the plain "no".
  if (has(['no problem', 'of course', 'பரவாயில்லை'])) return true;
  // A clear refusal wins over any yes-word around it ("I do not agree", "don't, okay?").
  if (has(["don't", 'dont', 'do not', 'not okay', 'not ok', 'not fine', 'disagree', 'never', 'இல்லை', 'வேண்டாம்', 'கூடாது', 'முடியாது'])) return false;
  const no = has(['no', 'nope', 'nah']);
  const yes = has(['yes', 'yeah', 'yep', 'ya', 'ok', 'okay', 'sure', 'fine', 'agree', 'go ahead', 'alright', 'all right', 'ஆம்', 'ஆமா', 'சரி', 'ஓகே', 'சம்மதம்']);
  if (yes === no) return undefined;
  return yes;
}

export type ConsentType = 'RECORDING' | 'TRANSCRIPT';

export function consentQuestion(lang: Lang, types: ConsentType[]): string {
  const rec = types.includes('RECORDING'), tr = types.includes('TRANSCRIPT');
  if (lang === 'ta') {
    const what = rec && tr ? 'இந்த அழைப்பைப் பதிவு செய்து எழுத்துப் பதிவை வைத்திருக்கலாமா' : rec ? 'இந்த அழைப்பைப் பதிவு செய்யலாமா' : 'இந்த அழைப்பின் எழுத்துப் பதிவை வைத்திருக்கலாமா';
    return `தொடர்வதற்கு முன்: எங்கள் சேவையை மேம்படுத்த, ${what}? ஆம் அல்லது இல்லை என்று சொல்லுங்கள்.`;
  }
  const what = rec && tr ? 'record this call and keep a written transcript' : rec ? 'record this call' : 'keep a written transcript of this call';
  return `Before we continue: to help us improve our service, may we ${what}? Please say yes or no.`;
}

export const CONSENT_PHRASES: Record<Lang, { again: string; yes: string; no: string }> = {
  en: { again: 'Sorry, please just say yes or no.', yes: 'Thank you. How can I help you today?', no: 'Understood, nothing from this call will be kept. How can I help you today?' },
  ta: { again: 'மன்னிக்கவும், ஆம் அல்லது இல்லை என்று மட்டும் சொல்லுங்கள்.', yes: 'நன்றி. நான் உங்களுக்கு எப்படி உதவ முடியும்?', no: 'சரி, இந்த அழைப்பிலிருந்து எதுவும் சேமிக்கப்படாது. நான் உங்களுக்கு எப்படி உதவ முடியும்?' },
};
