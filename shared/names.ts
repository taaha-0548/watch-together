import type { Member } from "./protocol";

/**
 * Two people may pick the same name; both are allowed and told apart in the UI by a short suffix (the colour comes from the name
 * itself, so the suffix is what separates them). The suffix follows join order, which is the order of `members`.
 * @state MEM-04 — duplicate display names: allowed, disambiguated (#2, #3 …) so "Bo" and "Bo" never look like one person.
 */
export function displayNames(members: Member[]): Map<string, string> {
  const seen = new Map<string, number>();
  const total = new Map<string, number>();
  for (const m of members) total.set(m.name, (total.get(m.name) ?? 0) + 1);
  const out = new Map<string, string>();
  for (const m of members) {
    const n = (seen.get(m.name) ?? 0) + 1;
    seen.set(m.name, n);
    out.set(m.userId, (total.get(m.name) ?? 1) > 1 ? `${m.name} #${n}` : m.name);
  }
  return out;
}
