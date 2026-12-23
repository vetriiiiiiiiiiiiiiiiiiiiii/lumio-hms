const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Item names that mention an active drug allergen (either direction, whole words). */
export function allergyConflicts(items: Array<{ medicineName: string }>, allergens: string[]): Array<{ medicine: string; allergen: string }> {
  const out: Array<{ medicine: string; allergen: string }> = [];
  for (const item of items) {
    const med = ` ${normalize(item.medicineName)} `;
    for (const a of allergens) {
      const al = normalize(a);
      if (!al) continue;
      if (med.includes(` ${al} `) || (al.includes(' ') ? false : med.split(' ').some((w) => w.length >= 4 && al.startsWith(w)))) {
        out.push({ medicine: item.medicineName, allergen: a });
      }
    }
  }
  return out;
}
