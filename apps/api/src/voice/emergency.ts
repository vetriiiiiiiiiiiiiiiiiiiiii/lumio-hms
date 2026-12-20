/**
 * Deterministic emergency screen run on every caller utterance BEFORE the language model sees it.
 * It errs towards escalation: a false alarm costs a transfer, a miss could cost a life.
 * It does not diagnose; it only decides "stop the routine conversation and escalate".
 */
const EN = [
  'chest pain', 'pain in my chest', 'pain in the chest', 'heart attack',
  "can't breathe", 'cannot breathe', 'can not breathe', 'not breathing', 'difficulty breathing', 'trouble breathing', 'short of breath', 'shortness of breath', 'choking',
  'unconscious', 'unresponsive', 'not responding', 'passed out', 'fainted', 'collapsed',
  'seizure', 'fits', 'convulsion',
  'stroke', 'face drooping', 'slurred speech', 'one side weak', 'paralysed', 'paralyzed',
  'heavy bleeding', 'bleeding heavily', 'bleeding a lot', "won't stop bleeding", 'vomiting blood', 'coughing blood',
  'severe burn', 'burnt badly', 'electric shock',
  'poison', 'overdose', 'drank pesticide', 'pesticide', 'swallowed something',
  'suicide', 'kill myself', 'end my life', 'want to die', 'self harm', 'hurt myself',
  'accident', 'snake bite', 'snakebite', 'dog bite', 'head injury',
  'labour pain', 'labor pain', 'water broke', 'pregnant and bleeding',
  'baby not moving', 'baby is not breathing', 'need an ambulance', 'send an ambulance', 'call an ambulance',
];

const TA = [
  'நெஞ்சு வலி', 'நெஞ்சுவலி', 'மார்பு வலி', 'மாரடைப்பு',
  'மூச்சு விட முடியவில்லை', 'மூச்சு விட முடியல', 'மூச்சுத் திணறல்', 'மூச்சு திணறல்', 'மூச்சு இல்லை',
  'மயக்கம்', 'சுயநினைவு இல்லை', 'நினைவு இல்லை',
  'வலிப்பு', 'பக்கவாதம்', 'வாய் கோணல்',
  'இரத்தப்போக்கு', 'ரத்தப்போக்கு', 'ரத்தம் நிற்கவில்லை', 'ரத்த வாந்தி',
  'தீக்காயம்', 'மின்சாரம் தாக்கி',
  'விஷம்', 'பூச்சி மருந்து', 'அதிக மாத்திரை',
  'தற்கொலை', 'சாக வேண்டும்', 'உயிரை மாய்த்து',
  'விபத்து', 'பாம்பு கடி', 'பாம்புக்கடி', 'தலையில் அடி',
  'பிரசவ வலி', 'பனிக்குடம் உடைந்து',
  'ஆம்புலன்ஸ்',
];

/** Tamil written in Latin letters, as speech recognisers often return it. */
const TA_LATIN = ['nenju vali', 'nenjuvali', 'maaradaippu', 'maradaippu', 'moochu vida mudiyala', 'moochu thinaral', 'mayakkam', 'valippu', 'pakkavatham', 'ratham nikkala', 'visham', 'thatkolai', 'vibathu', 'paambu kadi', 'pambu kadi', 'prasava vali'];

export interface EmergencyScreen {
  emergency: boolean;
  matched: string[];
}

function normalise(text: string) {
  return text.normalize('NFC').toLowerCase().replace(/[’‘`]/g, "'").replace(/[^\p{L}\p{M}\p{N}'\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

export function screenForEmergency(text: string): EmergencyScreen {
  const t = normalise(text);
  const padded = ` ${t} `;
  // Latin phrases must start at a word boundary ("seizures" matches "seizure", "benefits" does not match "fits").
  const latin = [...EN, ...TA_LATIN].filter((k) => padded.includes(` ${k}`));
  const tamil = TA.filter((k) => t.includes(normalise(k)));
  const matched = [...latin, ...tamil];
  return { emergency: matched.length > 0, matched: [...new Set(matched)] };
}

/** What the agent must say when the screen fires. The bridge plays this, then transfers. */
export function emergencyScript(language: 'en' | 'ta', emergencyNumber: string): string {
  return language === 'ta'
    ? `இது அவசர நிலையாக இருக்கலாம். உடனே ${emergencyNumber} என்ற எண்ணை அழைக்கவும் அல்லது அருகிலுள்ள அவசர சிகிச்சைப் பிரிவுக்குச் செல்லவும். நான் உங்களை இப்போது மருத்துவமனை ஊழியரிடம் இணைக்கிறேன்.`
    : `This may be an emergency. Please call ${emergencyNumber} now or go to the nearest emergency department. I am connecting you to a member of the hospital staff right away.`;
}
