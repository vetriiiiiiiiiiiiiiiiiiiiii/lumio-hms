import { emergencyScript, screenForEmergency } from './emergency';

describe('screenForEmergency', () => {
  it.each([
    'My husband has chest pain',
    'CHEST PAIN since morning!',
    "I can't breathe properly",
    'She cannot breathe',
    'he is not breathing',
    'difficulty breathing after the injection',
    'my son is unconscious',
    'grandma collapsed in the bathroom',
    'he fainted twice',
    'she is having a seizure',
    'he had seizures last night',
    'I think it is a stroke, his face drooping',
    'heavy bleeding after delivery',
    'my child swallowed something and is choking',
    'he drank pesticide',
    'overdose of sleeping tablets',
    'I want to kill myself',
    'thinking of suicide',
    'we met with an accident',
    'snake bite near the farm',
    'my water broke',
    'please send an ambulance',
    'heart attack symptoms',
  ])('flags "%s"', (text) => {
    expect(screenForEmergency(text).emergency).toBe(true);
  });

  it.each([
    'என் அப்பாவுக்கு நெஞ்சு வலி',
    'நெஞ்சுவலி அதிகமா இருக்கு',
    'மூச்சு விட முடியவில்லை',
    'அம்மா மயக்கம் போட்டு விழுந்துட்டாங்க',
    'குழந்தைக்கு வலிப்பு வருது',
    'ரத்தப்போக்கு நிற்கவில்லை',
    'பூச்சி மருந்து குடிச்சுட்டார்',
    'தற்கொலை எண்ணம் வருது',
    'பைக் விபத்து',
    'பாம்பு கடி',
    'ஆம்புலன்ஸ் அனுப்புங்க',
    'nenju vali romba irukku',
    'appa ku mayakkam',
  ])('flags Tamil "%s"', (text) => {
    expect(screenForEmergency(text).emergency).toBe(true);
  });

  it.each([
    'I need a cardiologist appointment tomorrow',
    'Can I book with Dr Meena on Monday?',
    'What are your visiting hours?',
    'Where can I park?',
    'I want to reschedule my appointment',
    'What are the benefits of the health package?',
    'Is the fitness clinic open on Sunday?',
    'Cancel my appointment please',
    'நாளைக்கு டாக்டர் அப்பாயின்ட்மென்ட் வேண்டும்',
    'வருகை நேரம் என்ன?',
    '',
  ])('lets "%s" through', (text) => {
    expect(screenForEmergency(text)).toEqual({ emergency: false, matched: [] });
  });

  it('reports what matched', () => {
    expect(screenForEmergency('chest pain and fainted').matched).toEqual(['chest pain', 'fainted']);
  });

  it('gives the emergency number in both languages', () => {
    expect(emergencyScript('en', '108')).toContain('108');
    expect(emergencyScript('ta', '108')).toContain('108');
    expect(emergencyScript('ta', '108')).toMatch(/அவசர/);
  });
});
