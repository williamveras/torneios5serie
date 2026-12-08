import { getCountries, getCountryCallingCode, parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/max";

export const callingCountries = getCountries();
export { getCountryCallingCode, type CountryCode };

export function registrationWhatsApp(value: string, country: CountryCode) {
  const input = value.trim();
  if (!/^\+?[0-9(][0-9 ().-]*$/.test(input)) return null;
  const number = parsePhoneNumberFromString(input, { defaultCountry: country, extract: false });
  if (!input.startsWith("+") && number?.countryCallingCode !== getCountryCallingCode(country)) return null;
  return number?.isValid() && !number.isNonGeographic() ? number : null;
}
