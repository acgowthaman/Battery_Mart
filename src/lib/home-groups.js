/**
 * The few top groups shown on the home page. A category belongs to a group when its name contains the
 * group's words, so every imported category does not need its own tile. Categories that match no group
 * (3 Wheeler, UPS, Accessories, ...) stay reachable from the Products page sidebar and by searching.
 * To change the home page tiles, edit this list.
 */
export const HOME_GROUPS = [
  { key: 'two-wheeler', label: 'Two-wheeler', heading: 'Two-wheeler batteries', pattern: /\b(?:2|two)[\s-]*wheelers?\b/i },
  { key: 'car', label: 'Car', heading: 'Car batteries', pattern: /\bcars?\b/i },
  { key: 'truck', label: 'Truck', heading: 'Truck batteries', pattern: /\btrucks?\b/i },
  { key: 'inverter', label: 'Inverter', heading: 'Inverters and inverter batteries', pattern: /inverter/i },
];

/**
 * Splits categories between the groups. A category goes to the first group it matches, never two.
 * @param categories rows with at least `name` (and `slug`, `count` where the caller needs them)
 * @returns one entry per group, in list order: { ...group, categories: [...] }
 */
export function categoriesByGroup(categories, groups = HOME_GROUPS) {
  const result = groups.map((group) => ({ ...group, categories: [] }));
  for (const category of categories) {
    const target = result.find((group) => group.pattern.test(String(category?.name ?? '')));
    if (target) target.categories.push(category);
  }
  return result;
}

export const findGroup = (key) => HOME_GROUPS.find((group) => group.key === key) ?? null;
