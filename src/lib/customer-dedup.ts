export interface CustomerLookupRecord {
  id: string;
  customerId: string;
  name: string;
  phone?: string | null;
  district?: string | null;
}

export type DuplicateCriteria = 'PHONE' | 'NAME' | 'BOTH' | 'NAME_OR_PHONE';

/** Collapse repeated whitespace and trim ends. */
export function normalizeWhitespace(value?: string | null): string {
  return String(value ?? '').trim().replace(/\s+/g, ' ');
}

/** Normalized lowercase key for customer name comparisons. */
export function normalizeCustomerNameKey(name?: string | null): string {
  return normalizeWhitespace(name).toLowerCase();
}

/** Normalized uppercase key for branch/district comparisons. */
export function normalizeDistrictKey(district?: string | null): string {
  return normalizeWhitespace(district).toUpperCase();
}

/** Extract canonical phone digits (last 10 digits when >= 10 digits). */
export function normalizePhoneKey(phone?: string | null): string {
  const digits = String(phone ?? '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

/** Compute next sequential CUST-XXXX numeric index from existing customerId values. */
export function getNextCustomerCodeNumber(
  records: Array<{ customerId?: string | null }>,
  fallbackCount = 0
): number {
  let maxId = 0;
  for (const r of records) {
    const match = r.customerId?.match(/^CUST-(\d+)$/);
    if (match) {
      const num = parseInt(match[1], 10);
      if (num > maxId) maxId = num;
    }
  }
  return maxId > 0 ? maxId + 1 : fallbackCount + 1;
}

function isSameNameAndBranch(
  candidate: CustomerLookupRecord,
  nameKey: string,
  districtKey: string
): boolean {
  if (!nameKey || normalizeCustomerNameKey(candidate.name) !== nameKey) return false;
  const candDistrict = normalizeDistrictKey(candidate.district);
  // Allow distinct store locations sharing a brand name when both specify different districts
  if (districtKey && candDistrict && districtKey !== candDistrict) return false;
  return true;
}

/** Find an existing customer matching the requested duplicate detection criteria. */
export function findMatchingCustomer<T extends CustomerLookupRecord>(
  existing: T[],
  incoming: { name?: string | null; phone?: string | null; district?: string | null },
  criteria: DuplicateCriteria
): T | undefined {
  const nameKey = normalizeCustomerNameKey(incoming.name);
  const districtKey = normalizeDistrictKey(incoming.district);
  const phoneKey = normalizePhoneKey(incoming.phone);

  return existing.find((c) => {
    const phoneMatch = phoneKey.length >= 7 && normalizePhoneKey(c.phone) === phoneKey;
    const nameMatch = isSameNameAndBranch(c, nameKey, districtKey);

    if (criteria === 'PHONE') return phoneMatch;
    if (criteria === 'NAME') return nameMatch;
    if (criteria === 'BOTH') return phoneKey.length >= 7 ? phoneMatch && nameMatch : nameMatch;
    return phoneMatch || nameMatch;
  });
}
