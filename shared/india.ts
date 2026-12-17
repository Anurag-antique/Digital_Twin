export const INDIAN_STATES_AND_UTS = [
  'Andaman and Nicobar Islands',
  'Andhra Pradesh',
  'Arunachal Pradesh',
  'Assam',
  'Bihar',
  'Chandigarh',
  'Chhattisgarh',
  'Dadra and Nagar Haveli and Daman and Diu',
  'Delhi',
  'Goa',
  'Gujarat',
  'Haryana',
  'Himachal Pradesh',
  'Jammu and Kashmir',
  'Jharkhand',
  'Karnataka',
  'Kerala',
  'Ladakh',
  'Lakshadweep',
  'Madhya Pradesh',
  'Maharashtra',
  'Manipur',
  'Meghalaya',
  'Mizoram',
  'Nagaland',
  'Odisha',
  'Puducherry',
  'Punjab',
  'Rajasthan',
  'Sikkim',
  'Tamil Nadu',
  'Telangana',
  'Tripura',
  'Uttar Pradesh',
  'Uttarakhand',
  'West Bengal',
] as const;

export type IndianStateOrUT = (typeof INDIAN_STATES_AND_UTS)[number];

export function isValidIndianStateOrUT(value: string): boolean {
  return (INDIAN_STATES_AND_UTS as readonly string[]).includes(value.trim());
}

export function validateIndianPinCode(pin: string): boolean {
  return /^[1-9][0-9]{5}$/.test(pin.trim());
}

/**
 * Normalizes Indian mobile (10-digit starting 6-9) and landline (STD + subscriber = 10 digits)
 * numbers into "+91XXXXXXXXXX" format. Returns null if invalid.
 */
export function normalizeIndianPhone(raw: string): string | null {
  const cleaned = raw.trim().replace(/[\s\-().]/g, '');
  let digits = cleaned;
  if (digits.startsWith('+91')) {
    digits = digits.slice(3);
  } else if (digits.startsWith('91') && digits.length === 12) {
    digits = digits.slice(2);
  } else if (digits.startsWith('0') && digits.length === 11) {
    digits = digits.slice(1);
  }

  if (!/^[1-9][0-9]{9}$/.test(digits)) {
    return null;
  }
  return `+91${digits}`;
}

const PIN_FIRST_DIGIT_STATES: Record<string, string[]> = {
  '1': ['Delhi', 'Haryana', 'Punjab', 'Himachal Pradesh', 'Jammu and Kashmir', 'Ladakh', 'Chandigarh'],
  '2': ['Uttar Pradesh', 'Uttarakhand'],
  '3': ['Rajasthan', 'Gujarat', 'Dadra and Nagar Haveli and Daman and Diu'],
  '4': ['Maharashtra', 'Goa', 'Madhya Pradesh', 'Chhattisgarh', 'Dadra and Nagar Haveli and Daman and Diu'],
  '5': ['Andhra Pradesh', 'Telangana', 'Karnataka'],
  '6': ['Tamil Nadu', 'Kerala', 'Puducherry', 'Lakshadweep'],
  '7': [
    'West Bengal',
    'Odisha',
    'Arunachal Pradesh',
    'Assam',
    'Manipur',
    'Meghalaya',
    'Mizoram',
    'Nagaland',
    'Sikkim',
    'Tripura',
    'Andaman and Nicobar Islands',
  ],
  '8': ['Bihar', 'Jharkhand'],
};

export function isPinConsistentWithState(pinCode: string, state: string): boolean {
  const firstDigit = pinCode.trim().charAt(0);
  const expectedStates = PIN_FIRST_DIGIT_STATES[firstDigit];
  if (!expectedStates) return false;
  return expectedStates.includes(state.trim());
}
